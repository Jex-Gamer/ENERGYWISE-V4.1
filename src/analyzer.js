const { fitExpectedUse, forecastNext, rateOutliers } = require("./baseline");

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function quantile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position), fraction = position - lower;
  return sorted[lower] + fraction * (sorted[Math.min(lower + 1, sorted.length - 1)] - sorted[lower]);
}
function sampleStdDev(values) {
  if (values.length < 2) return 0;
  const avg = mean(values);
  return Math.sqrt(values.reduce((sum, value) => sum + (value - avg) ** 2, 0) / (values.length - 1));
}
function correlation(x, y) {
  if (x.length !== y.length || x.length < 2) return null;
  const mx = mean(x), my = mean(y);
  const numerator = x.reduce((sum, value, i) => sum + (value - mx) * (y[i] - my), 0);
  const dx = x.reduce((sum, value) => sum + (value - mx) ** 2, 0);
  const dy = y.reduce((sum, value) => sum + (value - my) ** 2, 0);
  const denominator = Math.sqrt(dx * dy);
  return denominator === 0 ? null : numerator / denominator;
}
function linearRegression(x, y) {
  if (x.length !== y.length || x.length < 2) return null;
  const mx = mean(x), my = mean(y);
  const denominator = x.reduce((sum, value) => sum + (value - mx) ** 2, 0);
  if (denominator === 0) return null;
  const slope = x.reduce((sum, value, i) => sum + (value - mx) * (y[i] - my), 0) / denominator;
  const intercept = my - slope * mx;
  const predicted = x.map(value => intercept + slope * value);
  const total = y.reduce((sum, value) => sum + (value - my) ** 2, 0);
  const residual = y.reduce((sum, value, i) => sum + (value - predicted[i]) ** 2, 0);
  return { slope, intercept, rSquared: total === 0 ? null : 1 - residual / total, predicted };
}
function round(value, places = 2) {
  if (value === null || !Number.isFinite(value)) return null;
  return Number(value.toFixed(places));
}

function buildInsights(enriched, stats, fit, rateFlags) {
  const insights = [];
  const daily = enriched.map(b => b.daily_kwh);
  const typicalDaily = median(daily);
  const typicalRate = median(enriched.map(b => b.cost_per_kwh).filter(Number.isFinite));
  const currency = value => round(value, 2);
  const add = item => insights.push({ id: insights.length + 1, ...item });
  const label = b => `${b.period_start} to ${b.period_end}`;
  const modelOn = fit && fit.model !== "none";
  const basis = fit?.model === "weather" ? "what the weather predicts" : "what is normal for that time of year";

  if (modelOn) {
    const flagged = enriched.map((b, i) => ({ b, r: fit.rows[i] })).filter(x => x.r && x.r.flagged);
    if (flagged.length) {
      const excess = flagged.reduce((s, x) => s + x.r.excess_kwh, 0);
      const cost = flagged.reduce((s, x) => s + x.r.excess_kwh * (x.b.cost_per_kwh || typicalRate || 0), 0);
      add({
        category: fit.model === "weather" ? "Higher than the weather explains" : "Higher than the season explains", severity: "investigate", confidence: fit.model === "weather" ? "Moderate to high" : "Moderate",
        title: `${flagged.length} bill${flagged.length > 1 ? "s were" : " was"} well above ${basis}`,
        evidence: flagged.map(x => `${label(x.b)}: used ${currency(x.r.actual_daily_kwh)} kWh/day vs about ${currency(x.r.expected_daily_kwh)} expected (${x.r.residual_percent > 0 ? "+" : ""}${x.r.residual_percent}%)`).join("; ") + `. Together that is about ${currency(excess)} kWh more than expected.`,
        interpretation: `The comparison already accounts for ${fit.model === "weather" ? "heating and cooling weather" : "the normal seasonal swing"}, so this extra use is not just a hot summer or cold winter. Something else changed: guests, a new or failing appliance, a thermostat or schedule change, or a billing issue.`,
        action: "Think about what was different in these weeks, then check the biggest suspects: AC or heat-pump runtime and filter, water-heater settings, dryer and dehumidifier use, space heaters, and anything newly plugged in. A plug-in meter can test individual devices.",
        potential_kwh: currency(excess), potential_savings: currency(cost),
        savings_note: "Illustrative: the energy above what the model expected, valued at that bill's price per kWh. Not a measured or guaranteed saving.",
        periods: flagged.map(x => label(x.b))
      });
    } else {
      add({
        category: "No unexplained high use", severity: "info", confidence: fit.model === "weather" ? "Moderate to high" : "Moderate",
        title: "Every bill is in line with " + basis,
        evidence: `${fit.n_periods_used} bills were compared with the expected use for their weather${fit.model === "seasonal" ? "/season" : ""}. None was both statistically unusual and at least ${fit.thresholds.min_percent}% above expectation. The model explains ${Math.round((fit.r_squared || 0) * 100)}% of the ups and downs in your daily use.`,
        interpretation: "Big summer or winter bills here look like normal heating and cooling, not hidden waste. That does not rule out steady waste, such as always-on loads, because those look normal every month.",
        action: "Focus on steady loads and efficiency instead: see the Appliance Results tab and the weather split below.",
        potential_kwh: null, potential_savings: null, savings_note: "No savings estimate: no unexplained excess was found.", periods: []
      });
    }

    const recent = enriched.slice(-3).map((b, i, arr) => fit.rows[enriched.length - arr.length + i]).filter(Boolean);
    if (recent.length === 3) {
      const m = mean(recent.map(r => r.residual_percent));
      if (m >= 10) {
        add({
          category: "Recent upward shift", severity: "review", confidence: "Moderate",
          title: `The latest three bills average ${currency(m)}% above expected use`,
          evidence: `After adjusting for ${fit.model === "weather" ? "weather" : "season"}, the last three periods ran ${recent.map(r => (r.residual_percent > 0 ? "+" : "") + r.residual_percent + "%").join(", ")} versus expected.`,
          interpretation: "Several high bills in a row suggest a lasting change rather than a one-off.",
          action: "Look at what changed about when these bills began: new equipment, schedule changes, a thermostat or water-heater setting, or a failing appliance.",
          potential_kwh: null, potential_savings: null, savings_note: "Not estimated.", periods: enriched.slice(-3).map(label)
        });
      }
    }

    if (fit.end_use) {
      const e = fit.end_use;
      add({
        category: "Where your electricity goes", severity: "info", confidence: "Moderate",
        title: `Cooling uses about ${e.cooling_percent}% of your electricity and heating about ${e.heating_percent}%`,
        evidence: `A weather model splits your use into baseload (${e.baseload_percent}%, about ${e.per_year_kwh.baseload.toLocaleString()} kWh/yr), cooling (${e.per_year_kwh.cooling.toLocaleString()} kWh/yr) and heating (${e.per_year_kwh.heating.toLocaleString()} kWh/yr).`,
        interpretation: "Heating and cooling are usually the largest and most changeable part of a home's electric bill, so thermostat settings and equipment condition matter most there.",
        action: "Set cooling a few degrees higher and heating a few degrees lower when you are away or asleep, change air filters on schedule, and seal obvious air leaks. Ask the AI assistant to estimate what a specific change could save for your home.",
        potential_kwh: null, potential_savings: null, savings_note: e.note, periods: []
      });
    }
  } else {
    const highPeriods = enriched.filter(b => b.daily_kwh > stats.q3 + 1.5 * stats.iqr && b.daily_kwh > typicalDaily);
    if (highPeriods.length) {
      const excessKwh = highPeriods.reduce((sum, b) => sum + Math.max(0, b.daily_kwh - typicalDaily) * b.billing_days, 0);
      add({
        category: "Unusually high consumption (not weather-adjusted)", severity: "investigate", confidence: "Low to moderate",
        title: `${highPeriods.length} billing period${highPeriods.length > 1 ? "s" : ""} had unusually high daily use`,
        evidence: `These periods exceeded the upper screening threshold for your own history, about ${currency(excessKwh)} kWh above the median daily-use baseline (${currency(typicalDaily)} kWh/day).`,
        interpretation: "Without weather or a full year of history, a hot summer or cold winter looks the same as waste. Treat this as a lead only.",
        action: "Add your city or ZIP above so each bill can be compared with the weather that period, which gives a much more reliable answer.",
        potential_kwh: currency(excessKwh), potential_savings: null,
        savings_note: "No dollar estimate: weather may explain this use.", periods: highPeriods.map(label)
      });
    }
  }

  const recentBills = enriched.slice(-3), olderBills = enriched.slice(0, -3);
  if (recentBills.length === 3 && olderBills.length >= 3) {
    const recentRate = mean(recentBills.map(b => b.cost_per_kwh).filter(Number.isFinite));
    const olderRate = median(olderBills.map(b => b.cost_per_kwh).filter(Number.isFinite));
    if (recentRate && olderRate && recentRate > olderRate * 1.08) {
      const pct = ((recentRate - olderRate) / olderRate) * 100;
      add({
        category: "Electricity price", severity: "review", confidence: "Moderate",
        title: `You are paying ${currency(pct)}% more per kWh on the latest three bills`,
        evidence: `Latest three bills: about $${round(recentRate, 3)}/kWh, versus a typical $${round(olderRate, 3)}/kWh earlier (current charges divided by kWh).`,
        interpretation: "Higher cost per kWh can come from a rate increase, fuel adjustments, fees, or a different rate plan, not necessarily from using more electricity.",
        action: "Compare the rate lines and fees on a recent bill with an older one, and ask your utility whether a time-of-use or budget plan fits your habits.",
        potential_kwh: null, potential_savings: null, savings_note: "No energy-savings estimate: this pattern may be price-driven.", periods: recentBills.map(label)
      });
    }
  }

  add({
    category: "Important data gap", severity: "info", confidence: "High",
    title: "Monthly bills cannot show when during the day electricity is used",
    evidence: "Each billing period gives one total kWh, not hourly readings.",
    interpretation: "Overnight baseload, repeated peaks and time-of-day patterns are hidden in monthly totals.",
    action: "If your utility offers it, download hourly or 15-minute data (often called Green Button data). Device-level checks are on the Appliance Results tab.",
    potential_kwh: null, potential_savings: null, savings_note: "No savings estimate without finer-grained data.", periods: []
  });

  return insights;
}

// Compact, rule-based verdict for the "Hidden waste" tab: what is unusual, what it cost, and where the money goes.
function wasteSummary(enriched, fit, rateFlags, typicalRate) {
  const rows = fit.rows || [];
  const flagged = [];
  enriched.forEach((b, i) => {
    const r = rows[i];
    const rf = rateFlags.find(x => x.period_start === b.period_start);
    const useFlag = Boolean(r && r.flagged);
    const expectedCost = r ? r.expected_daily_kwh * b.billing_days * typicalRate : null;
    const costExcess = expectedCost === null ? null : b.current_charges - expectedCost;
    const costFlag = costExcess !== null && costExcess >= Math.max(30, 0.35 * expectedCost);
    const priceFlag = Boolean(rf && rf.percent_off > 0);
    if (!useFlag && !costFlag && !(priceFlag && rf && rf.charges - rf.kwh * typicalRate >= 20)) return;
    const priceExtra = priceFlag ? Math.max(0, b.current_charges - b.electricity_kwh * typicalRate) : 0;
    const useExtra = useFlag ? r.excess_kwh * typicalRate : 0;
    const extra = Math.max(useExtra, priceExtra, costFlag ? costExcess : 0);
    const kind = useFlag && (priceFlag || costFlag) ? "both" : useFlag ? "use" : "price";
    flagged.push({
      period: `${b.period_start} to ${b.period_end}`, period_start: b.period_start, kind,
      actual_cost: round(b.current_charges), typical_cost: expectedCost === null ? null : round(expectedCost),
      actual_kwh: round(b.electricity_kwh, 0), expected_kwh: r ? round(r.expected_daily_kwh * b.billing_days, 0) : null,
      excess_kwh: useFlag ? round(r.excess_kwh, 0) : 0, excess_cost: round(extra),
      percent_above: useFlag ? r.residual_percent : (expectedCost ? round((costExcess / expectedCost) * 100, 0) : null),
      price_per_kwh: round(b.cost_per_kwh, 3), why: kind === "price" ? "price per kWh far above normal while kWh use was normal" : kind === "use" ? "more kWh than the weather explains" : "more kWh than expected and a high price per kWh"
    });
  });
  const excessKwh = flagged.reduce((s, f) => s + f.excess_kwh, 0);
  const excessCost = flagged.reduce((s, f) => s + f.excess_cost, 0);
  const eu = fit.end_use;
  const years = enriched.reduce((s, b) => s + b.billing_days, 0) / 365;
  const money = k => k === undefined || k === null ? null : round(k * typicalRate, 0);
  let verdict, level;
  const worst = [...flagged].sort((a, c) => c.excess_cost - a.excess_cost)[0];
  if (flagged.length) {
    level = "investigate";
    verdict = `Hidden waste found: ${flagged.length} billing period${flagged.length > 1 ? "s" : ""} cost about $${fmtInt(excessCost)} more than they should have.`;
    if (worst) verdict += ` Biggest: ${worst.period_start} cost $${fmtInt(worst.actual_cost)}${worst.typical_cost !== null ? ` vs about $${fmtInt(worst.typical_cost)} typical` : ""} (${worst.why}${worst.kind === "price" ? `, $${worst.price_per_kwh}/kWh vs your usual $${round(typicalRate, 3)}` : ""}).`;
  } else if (fit.model === "none" || !rows.some(Boolean)) {
    verdict = "Not enough data yet to tell what is unusual. About 10 bills spanning a year, or 8 bills plus your city, lets ENERGYWISE compare each bill with what it should have been."; level = "unknown";
  } else {
    verdict = `No billing period stands out. Every bill is within the normal range for the ${fit.model === "weather" ? "weather" : "season"}.`; level = "ok";
  }
  return {
    level, verdict, model: fit.model, typical_rate_per_kwh: round(typicalRate, 4),
    flagged_periods: flagged, excess_kwh: round(excessKwh, 0), excess_cost: round(excessCost, 0), price_flag_count: rateFlags.length,
    always_on_cost_per_year: eu ? money(eu.per_year_kwh.baseload) : null, cooling_cost_per_year: eu ? money(eu.per_year_kwh.cooling) : null, heating_cost_per_year: eu ? money(eu.per_year_kwh.heating) : null,
    years_of_data: round(years, 1)
  };
}
const fmtInt = v => Math.round(v).toLocaleString("en-US");

function analyzeBills(rawBills) {
  const bills = [...rawBills].sort((a, b) => a.period_start.localeCompare(b.period_start));
  if (bills.length < 3) throw new Error("At least 3 billing records are needed.");
  const enriched = bills.map(bill => ({
    ...bill,
    daily_kwh: bill.electricity_kwh / bill.billing_days,
    daily_charge: bill.current_charges / bill.billing_days,
    cost_per_kwh: bill.electricity_kwh > 0 ? bill.current_charges / bill.electricity_kwh : null
  }));
  const daily = enriched.map(b => b.daily_kwh);
  const usage = enriched.map(b => b.electricity_kwh);
  const charges = enriched.map(b => b.current_charges);
  const dailyCharges = enriched.map(b => b.daily_charge);
  const avg = mean(daily), med = median(daily), sd = sampleStdDev(daily);
  const q1 = quantile(daily, 0.25), q3 = quantile(daily, 0.75), iqr = q3 - q1;
  const mad = median(daily.map(value => Math.abs(value - med)));
  const robustScale = 1.4826 * mad;
  const regression = linearRegression(enriched.map((_, i) => i + 1), daily);
  const anomalyResults = enriched.map((bill, index) => {
    const z = sd === 0 ? 0 : (bill.daily_kwh - avg) / sd;
    const robustZ = robustScale === 0 ? (bill.daily_kwh === med ? 0 : null) : (bill.daily_kwh - med) / robustScale;
    const iqrFlag = bill.daily_kwh < q1 - 1.5 * iqr || bill.daily_kwh > q3 + 1.5 * iqr;
    const madFlag = robustZ !== null && Math.abs(robustZ) >= 3;
    return { period_start: bill.period_start, period_end: bill.period_end, electricity_kwh: round(bill.electricity_kwh), daily_kwh: round(bill.daily_kwh), z_score: round(z, 3), robust_z_score: round(robustZ, 3), iqr_flag: iqrFlag, mad_flag: madFlag, flagged: iqrFlag || madFlag, change_percent: index === 0 ? null : round(((daily[index] - daily[index - 1]) / daily[index - 1]) * 100) };
  });
  const fit = fitExpectedUse(enriched);
  const rateFlags = rateOutliers(enriched);
  const nextBill = forecastNext(enriched, fit);
  const nextDaily = regression ? Math.max(0, regression.intercept + regression.slope * (enriched.length + 1)) : avg;
  const typicalDays = median(enriched.map(b => b.billing_days));
  const typicalRate = median(enriched.filter(b => b.cost_per_kwh !== null).map(b => b.cost_per_kwh)) || 0;
  const waste = wasteSummary(enriched, fit, rateFlags, typicalRate);
  const stats = { mean_daily_kwh: round(avg), median_daily_kwh: round(med), sample_standard_deviation: round(sd), sample_variance: round(sd ** 2), minimum_daily_kwh: round(Math.min(...daily)), maximum_daily_kwh: round(Math.max(...daily)), q1: round(q1), q3: round(q3), iqr: round(iqr), mad: round(mad), coefficient_of_variation: avg === 0 ? null : round(sd / avg, 4) };
  return {
    recordCount: enriched.length,
    summary: { total_kwh: round(usage.reduce((a, b) => a + b, 0)), total_charges: round(charges.reduce((a, b) => a + b, 0)), average_bill: round(mean(charges)), average_kwh_per_bill: round(mean(usage)), average_daily_kwh: round(avg), median_daily_kwh: round(med), average_cost_per_kwh: round(mean(enriched.filter(b => b.cost_per_kwh !== null).map(b => b.cost_per_kwh)), 4) },
    statistics: stats,
    relationships: { correlation_usage_and_charges: round(correlation(usage, charges), 4), correlation_daily_usage_and_daily_charge: round(correlation(daily, dailyCharges), 4) },
    regression: regression ? { slope_daily_kwh_per_period: round(regression.slope, 4), intercept: round(regression.intercept, 4), r_squared: round(regression.rSquared, 4), fitted_daily_kwh: regression.predicted.map(value => round(value)) } : null,
    forecast: { estimated_next_period_daily_kwh: round(nextDaily), assumed_next_period_days: round(typicalDays, 1), estimated_next_period_kwh: round(nextDaily * typicalDays), method: "Simple linear trend across billing periods", caution: "Exploratory only. This model does not adjust for season, weather, occupancy, or rate changes." },
    anomalies: anomalyResults,
    expected_use: { model: fit.model, note: fit.note || null, r_squared: fit.r_squared ?? null, typical_error_kwh_per_day: fit.scale_kwh_per_day ?? null, periods_used: fit.n_periods_used ?? 0, coefficients: fit.coefficients || null, end_use: fit.end_use || null, thresholds: fit.thresholds || null, rows: fit.rows },
    next_bill: nextBill,
    waste_summary: waste,
    rate_outliers: rateFlags,
    year_over_year: yearOverYear(enriched),
    plain_trend: plainTrend(regression, enriched, daily),
    insights: buildInsights(enriched, { q1, q3, iqr }, fit, rateFlags),
    chart_data: enriched.map((bill, index) => ({ billing_days: bill.billing_days, period: `${bill.period_start} to ${bill.period_end}`, period_start: bill.period_start, usage_kwh: round(bill.electricity_kwh), daily_kwh: round(bill.daily_kwh), charges: round(bill.current_charges), daily_charge: round(bill.daily_charge), cost_per_kwh: round(bill.cost_per_kwh, 4), regression_daily_kwh: regression ? round(regression.predicted[index]) : null, expected_daily_kwh: fit.rows[index]?.expected_daily_kwh ?? null, upper_daily_kwh: fit.rows[index]?.upper_daily_kwh ?? null, residual_percent: fit.rows[index]?.residual_percent ?? null, expected_cost: fit.rows[index] ? round(fit.rows[index].expected_daily_kwh * bill.billing_days * typicalRate) : null, upper_cost: fit.rows[index] ? round(fit.rows[index].upper_daily_kwh * bill.billing_days * typicalRate) : null, price_flag: rateFlags.some(r => r.period_start === bill.period_start), cost_excess: fit.rows[index] ? round(bill.current_charges - fit.rows[index].expected_daily_kwh * bill.billing_days * typicalRate) : null, cost_flag: Boolean(fit.rows[index]) && (bill.current_charges - fit.rows[index].expected_daily_kwh * bill.billing_days * typicalRate) >= Math.max(30, 0.35 * fit.rows[index].expected_daily_kwh * bill.billing_days * typicalRate), weather_flagged: Boolean(fit.rows[index]?.flagged), avg_temp_f: bill.average_temperature_f ?? null, cdd: bill.cooling_degree_days ?? null, hdd: bill.heating_degree_days ?? null }))
  };
}
function yearOverYear(enriched) {
  const last = enriched[enriched.length - 1];
  const mid = b => (new Date(`${b.period_start}T00:00:00Z`).getTime() + new Date(`${b.period_end}T00:00:00Z`).getTime()) / 2;
  const target = mid(last) - 365 * 86400000;
  const best = enriched.slice(0, -1).map(b => ({ b, d: Math.abs(mid(b) - target) / 86400000 })).sort((a, c) => a.d - c.d)[0];
  if (!best || best.d > 21) return null;
  const p = best.b;
  const dk = last.daily_kwh, pk = p.daily_kwh;
  return {
    current_period: `${last.period_start} to ${last.period_end}`, previous_period: `${p.period_start} to ${p.period_end}`,
    current_kwh: round(last.electricity_kwh, 0), previous_kwh: round(p.electricity_kwh, 0), current_cost: round(last.current_charges), previous_cost: round(p.current_charges),
    daily_use_change_percent: round(((dk - pk) / pk) * 100, 1), cost_change_percent: p.current_charges > 0 ? round(((last.current_charges - p.current_charges) / p.current_charges) * 100, 1) : null
  };
}

function plainTrend(regression, enriched, daily) {
  if (!regression) return null;
  const perYearKwhDay = regression.slope * 12;
  const avg = mean(daily);
  const r2 = regression.rSquared;
  const weak = r2 === null || r2 < 0.2;
  return {
    slope_kwh_per_day_per_period: round(regression.slope, 4), change_per_year_kwh_per_day: round(perYearKwhDay, 2), change_per_year_percent: avg ? round((perYearKwhDay / avg) * 100, 1) : null, r_squared: round(r2, 4), weak,
    summary: weak
      ? `The straight-line trend explains only ${round((r2 || 0) * 100, 0)}% of the ups and downs, because seasons swing your use far more than any long-term drift. Treat the trend as unreliable.`
      : `On a straight-line basis your daily use is ${perYearKwhDay >= 0 ? "rising" : "falling"} by about ${Math.abs(round(perYearKwhDay, 1))} kWh/day per year, and the line explains ${round(r2 * 100, 0)}% of the variation.`
  };
}

module.exports = { analyzeBills, mean, median, quantile, sampleStdDev, correlation, linearRegression };
