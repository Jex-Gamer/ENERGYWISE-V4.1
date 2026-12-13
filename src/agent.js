// Tools the AI assistant can call. They run on the server against the household's own analysis,
// so numbers come from real calculations instead of from the language model's memory.

const round = (v, p = 2) => (typeof v === "number" && Number.isFinite(v) ? Number(v.toFixed(p)) : null);

const DECLARATIONS = [
  { name: "get_bill", description: "Look up one billing period: kWh, cost, price per kWh, weather, and what the model expected for that period. Pass a date inside the period, or 'latest', 'highest' or 'lowest' (by daily kWh).", parameters: { type: "object", properties: { which: { type: "string", description: "A date like 2026-07-20, or latest, highest, lowest" } }, required: ["which"] } },
  { name: "compare_periods", description: "Compare two billing periods (each given by a date inside it, or latest/highest/lowest): usage, cost, weather and differences.", parameters: { type: "object", properties: { a: { type: "string" }, b: { type: "string" } }, required: ["a", "b"] } },
  { name: "weather_model_summary", description: "Summary of the expected-use model: model type, accuracy, baseload vs cooling vs heating split, the typical error, and which bills were flagged as higher than expected.", parameters: { type: "object", properties: {} } },
  { name: "estimate_savings", description: "Estimate yearly savings for a specific change using this household's own data. action: raise_cooling_setpoint_f (amount = degrees F), lower_heating_setpoint_f (amount = degrees F), remove_appliance (appliance).", parameters: { type: "object", properties: { action: { type: "string", enum: ["raise_cooling_setpoint_f", "lower_heating_setpoint_f", "remove_appliance"] }, amount: { type: "number" }, appliance: { type: "string" } }, required: ["action"] } },
  { name: "appliance_details", description: "Details for one appliance from the household's list: yearly kWh, hours per week, implied watts, typical ranges and cost.", parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } },
  { name: "calculate", description: "Evaluate an arithmetic expression exactly, for example '1234*0.18'. Use this for any sums, differences, or percentages instead of computing in your head.", parameters: { type: "object", properties: { expression: { type: "string" } }, required: ["expression"] } }
];

function createToolbox({ analysis, appliances }) {
  const rows = analysis?.chart_data || [];
  const expected = analysis?.expected_use;
  const rate = analysis?.next_bill?.rate_per_kwh || analysis?.summary?.average_cost_per_kwh || null;

  const shape = (r, i) => ({
    period: r.period, billing_days: r.billing_days, kwh: r.usage_kwh, kwh_per_day: r.daily_kwh, charges_usd: r.charges, usd_per_kwh: r.cost_per_kwh,
    avg_temp_f: r.avg_temp_f, cooling_degree_days: r.cdd, heating_degree_days: r.hdd,
    expected_kwh_per_day: expected?.rows?.[i]?.expected_daily_kwh ?? null, difference_percent_vs_expected: expected?.rows?.[i]?.residual_percent ?? null, flagged_higher_than_expected: Boolean(expected?.rows?.[i]?.flagged)
  });

  function pick(which) {
    if (!rows.length) return -1;
    const w = String(which || "").toLowerCase().trim();
    if (w === "latest" || w === "last" || w === "newest") return rows.length - 1;
    if (w === "highest" || w === "max") return rows.reduce((b, r, i) => (r.daily_kwh > rows[b].daily_kwh ? i : b), 0);
    if (w === "lowest" || w === "min") return rows.reduce((b, r, i) => (r.daily_kwh < rows[b].daily_kwh ? i : b), 0);
    const m = w.match(/(\d{4})-(\d{2})(?:-(\d{2}))?/);
    if (m) {
      const d = `${m[1]}-${m[2]}-${m[3] || "15"}`;
      const exact = rows.findIndex(r => r.period_start <= d && d <= (r.period.split(" to ")[1] || r.period_start));
      if (exact >= 0) return exact;
      const t = new Date(`${d}T00:00:00Z`).getTime();
      return rows.map((r, i) => [Math.abs(new Date(`${r.period_start}T00:00:00Z`).getTime() - t), i]).sort((a, b) => a[0] - b[0])[0][1];
    }
    return -1;
  }

  function findAppliance(name) {
    const n = String(name || "").toLowerCase();
    return appliances?.appliances?.find(a => a.appliance.toLowerCase() === n) || appliances?.appliances?.find(a => a.appliance.toLowerCase().includes(n) || n.includes(a.appliance.toLowerCase()));
  }

  function annualDegreeReduction(key, degrees) {
    const withW = rows.filter(r => Number.isFinite(r[key]));
    if (!withW.length) return null;
    const days = withW.reduce((s, r) => s + r.billing_days, 0);
    const reduction = withW.reduce((s, r) => s + Math.min(r[key], degrees * r.billing_days), 0);
    return (reduction / days) * 365;
  }

  const run = {
    get_bill({ which }) { const i = pick(which); return i < 0 ? { error: "No matching billing period. Use a date like 2026-07-20, or latest/highest/lowest." } : shape(rows[i], i); },
    compare_periods({ a, b }) {
      const ia = pick(a), ib = pick(b);
      if (ia < 0 || ib < 0) return { error: "Could not find one of those periods." };
      const A = shape(rows[ia], ia), B = shape(rows[ib], ib);
      const pct = (x, y) => (y ? round(((x - y) / y) * 100, 1) : null);
      return { a: A, b: B, kwh_per_day_change_percent: pct(A.kwh_per_day, B.kwh_per_day), cost_change_percent: pct(A.charges_usd, B.charges_usd), price_per_kwh_change_percent: pct(A.usd_per_kwh, B.usd_per_kwh) };
    },
    weather_model_summary() {
      if (!expected || expected.model === "none") return { error: expected?.note || "No expected-use model is available. Add a location on the Hidden Waste tab." };
      return {
        model: expected.model === "weather" ? "weather-adjusted (heating/cooling degree days)" : "seasonal pattern only (no weather)",
        accuracy_r_squared: expected.r_squared, typical_error_kwh_per_day: expected.typical_error_kwh_per_day, coefficients: expected.coefficients, end_use_split: expected.end_use,
        flagged_periods: rows.map((r, i) => (expected.rows[i]?.flagged ? { period: r.period, ...expected.rows[i] } : null)).filter(Boolean)
      };
    },
    estimate_savings({ action, amount, appliance }) {
      if (!rate) return { error: "No price per kWh is available." };
      if (action === "raise_cooling_setpoint_f" || action === "lower_heating_setpoint_f") {
        const cooling = action === "raise_cooling_setpoint_f";
        const coef = expected?.coefficients?.[cooling ? "cooling_kwh_per_day_per_cdd" : "heating_kwh_per_day_per_hdd"];
        const deg = Number(amount);
        if (!coef || !(deg > 0) || deg > 15) return { error: "This needs a weather-adjusted model (set the household location on the Hidden Waste tab) and a setpoint change between 1 and 15 degrees F." };
        const reduce = annualDegreeReduction(cooling ? "cdd" : "hdd", deg);
        const full = coef * reduce;
        return {
          action, degrees_f: deg, modeled_kwh_per_year_upper: round(full, 0), kwh_per_year_range: [round(full * 0.5, 0), round(full, 0)], cost_per_year_range_usd: [round(full * 0.5 * rate, 0), round(full * rate, 0)], price_per_kwh_used: round(rate, 4),
          method: `Each degree of ${cooling ? "cooling" : "heating"} setpoint change removes about one degree-day per day of demand. The model's ${cooling ? "cooling" : "heating"} response (${coef} kWh/day per degree-day) is applied to those degree-days. The lower number assumes only half the modeled effect is realized.`,
          caveat: "Estimate from your own bills and weather, not a guarantee. Real savings depend on the building, equipment and how the thermostat is used."
        };
      }
      const a = findAppliance(appliance);
      if (!a) return { error: `No appliance matching "${appliance}" in the list. Available: ${(appliances?.appliances || []).map(x => x.appliance).join(", ") || "none loaded"}.` };
      if (action === "remove_appliance") return { appliance: a.appliance, kwh_per_year: a.annual_kwh, cost_per_year_usd: round(a.annual_kwh * rate, 0), price_per_kwh_used: round(rate, 4), caveat: "Uses the rating in the appliance list; if that rating is doubtful, so is this." };
      return { error: "Unknown action." };
    },
    appliance_details({ name }) {
      const a = findAppliance(name);
      if (!a) return { error: `No appliance matching "${name}".` };
      return { name: a.appliance, quantity: a.quantity, kwh_per_year: a.annual_kwh, hours_per_week: a.hours_per_week, implied_average_watts: a.implied_avg_watts, typical_kwh_per_unit_range: a.typical ? [a.typical.low, a.typical.high] : null, typical_watts_range: a.typical ? [a.typical.watts_low, a.typical.watts_high] : null, rating_check: a.status, power_check: a.watts_status, cost_per_year_usd: a.annual_cost, share_of_household_percent: a.share_of_household === null ? null : round(a.share_of_household * 100, 1) };
    },
    calculate({ expression }) {
      const e = String(expression || "").replace(/,/g, "").trim();
      if (!e || e.length > 120 || !/^[0-9+\-*/().%\s]+$/.test(e)) return { error: "Only numbers and + - * / ( ) are allowed." };
      try {
        const v = Function(`"use strict"; return (${e.replace(/(\d+(?:\.\d+)?)%/g, "($1/100)")});`)();
        return Number.isFinite(v) ? { expression: e, result: round(v, 4) } : { error: "The result is not a finite number." };
      } catch { return { error: "Could not evaluate that expression." }; }
    }
  };

  const labels = {
    get_bill: a => `Looking up the ${a.which} bill`, compare_periods: () => "Comparing two billing periods", weather_model_summary: () => "Checking the weather model",
    estimate_savings: () => "Estimating savings from your own data", appliance_details: a => `Checking ${a.name}`, calculate: () => "Calculating"
  };

  return {
    declarations: DECLARATIONS,
    describe: call => (labels[call.name] ? labels[call.name](call.args || {}) : "Working"),
    execute(call) {
      const fn = run[call.name];
      if (!fn) return { error: `Unknown tool ${call.name}.` };
      try { return fn(call.args || {}); } catch { return { error: "That lookup failed." }; }
    }
  };
}

module.exports = { createToolbox };
