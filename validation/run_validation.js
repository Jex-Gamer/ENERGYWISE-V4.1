#!/usr/bin/env node
// Detector validation experiment.
//
// Question: if extra electricity use is secretly added to some bills, which detector finds it,
// and how often does it raise a false alarm on normal bills?
//
// Method: simulate households whose electricity depends on daily temperature (baseload + cooling +
// heating + random variation). Inject a known extra load (+20%, +40%, +60%) into two randomly chosen
// bills. Run each detector and compare its flags with the truth.
//
// Detectors compared:
//   A. Whole-history screen   (IQR / MAD outlier test, ignores weather and season)
//   B. Seasonal-only model    (expected use from time of year only, no weather needed)
//   C. Weather-adjusted model (expected use from heating/cooling degree days)  <- used by the app
//   D. Gemini alone           (optional: --gemini N, needs GEMINI_API_KEY and internet)
//
// Usage: node validation/run_validation.js [--households 400] [--seed 20260101] [--gemini 0]

const fs = require("fs");
const path = require("path");
try { process.loadEnvFile(path.join(__dirname, "..", ".env")); } catch { /* optional */ }
const { analyzeBills } = require("../src/analyzer");

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith("--") ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []));
const N = Number(args.households || 400);
const SEED = Number(args.seed || 20260101);
const GEMINI_N = Number(args.gemini || 0);
const MAGNITUDES = [0, 0.2, 0.4, 0.6];

function rng(seed) {
  let a = seed >>> 0;
  const uniform = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const normal = () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
  return { uniform, normal, between: (lo, hi) => lo + (hi - lo) * uniform(), int: (lo, hi) => Math.floor(lo + (hi - lo + 1) * uniform()) };
}

const iso = t => new Date(t).toISOString().slice(0, 10);
const DAY = 86400000;

function makeHousehold(r, weatherNoise) {
  const mean = r.between(48, 74), amp = r.between(11, 24);
  const base = r.between(8, 24), cool = r.between(0.35, 1.7), heat = r.between(0, 0.9);
  const periods = 24;
  let start = Date.UTC(2023, 0, r.int(1, 28));
  let tempAnom = 0;
  const bills = [];
  for (let p = 0; p < periods; p++) {
    const days = r.int(28, 34);
    let kwh = 0, cdd = 0, hdd = 0, tsum = 0;
    for (let d = 0; d < days; d++) {
      const t0 = start + d * DAY;
      const doy = (t0 - Date.UTC(new Date(t0).getUTCFullYear(), 0, 0)) / DAY;
      tempAnom = 0.7 * tempAnom + 3.2 * r.normal();
      const T = mean - amp * Math.cos((2 * Math.PI * (doy - 20)) / 365.25) + tempAnom;
      const c = Math.max(0, T - 65), h = Math.max(0, 65 - T);
      kwh += base + cool * c + heat * h;
      cdd += c; hdd += h; tsum += T;
    }
    kwh *= 1 + 0.05 * r.normal(); // household-behaviour variation, unrelated to weather
    const price = r.between(0.11, 0.2);
    const end = start + (days - 1) * DAY;
    const wn = weatherNoise ? 1 + weatherNoise * r.normal() : 1;
    bills.push({
      due_date: null, period_start: iso(start), period_end: iso(end), billing_days: days,
      electricity_kwh: Math.max(50, kwh), current_charges: Math.max(50, kwh) * price,
      cooling_degree_days: Math.max(0, cdd * wn), heating_degree_days: Math.max(0, hdd * (weatherNoise ? 1 + weatherNoise * r.normal() : 1)), average_temperature_f: tsum / days
    });
    start = end + DAY;
  }
  return bills;
}

function inject(bills, idxs, magnitude) {
  return bills.map((b, i) => (idxs.includes(i) && magnitude > 0 ? { ...b, electricity_kwh: b.electricity_kwh * (1 + magnitude), current_charges: b.current_charges * (1 + magnitude) } : { ...b }));
}

const stripWeather = bills => bills.map(b => ({ ...b, cooling_degree_days: null, heating_degree_days: null, average_temperature_f: null }));

function detectors(bills) {
  const withW = analyzeBills(bills);
  const noW = analyzeBills(stripWeather(bills));
  return {
    "A. Whole-history screen": withW.anomalies.map(a => a.flagged),
    "B. Seasonal-only model": noW.expected_use.rows.map(r => Boolean(r?.flagged)),
    "C. Weather-adjusted model": withW.expected_use.rows.map(r => Boolean(r?.flagged))
  };
}

function newTally() { return { tp: 0, fn: 0, fp: 0, tn: 0 }; }
const rate = (a, b) => (a + b === 0 ? null : a / (a + b));
const pct = v => (v === null ? null : Number((v * 100).toFixed(1)));

function summarize(name, byM) {
  const row = { detector: name, by_magnitude: {} };
  for (const m of MAGNITUDES) {
    const t = byM[m];
    row.by_magnitude[`${m * 100}`] = { recall_percent: m === 0 ? null : pct(rate(t.tp, t.fn)), false_alarm_percent_of_normal_bills: pct(rate(t.fp, t.tn)), precision_percent: m === 0 ? null : pct(rate(t.tp, t.fp)), ...t };
  }
  const pooled = MAGNITUDES.filter(m => m > 0).reduce((a, m) => ({ tp: a.tp + byM[m].tp, fn: a.fn + byM[m].fn, fp: a.fp + byM[m].fp }), { tp: 0, fn: 0, fp: 0 });
  const p = rate(pooled.tp, pooled.fp), rc = rate(pooled.tp, pooled.fn);
  row.overall = { recall_percent: pct(rc), precision_percent: pct(p), f1_percent: p && rc ? pct((2 * p * rc) / (p + rc)) : null };
  return row;
}

function runScenario(label, weatherNoise, seed) {
  const r = rng(seed);
  const tallies = {};
  const ensure = (d, m) => ((tallies[d] ||= {})[m] ||= newTally());
  for (let h = 0; h < N; h++) {
    const base = makeHousehold(r, weatherNoise);
    const idxs = [r.int(3, 10), r.int(14, 22)];
    for (const m of MAGNITUDES) {
      const flags = detectors(inject(base, idxs, m));
      for (const [name, f] of Object.entries(flags)) {
        const t = ensure(name, m);
        f.forEach((flag, i) => {
          const truth = m > 0 && idxs.includes(i);
          if (truth && flag) t.tp++; else if (truth) t.fn++; else if (flag) t.fp++; else t.tn++;
        });
      }
    }
  }
  return { scenario: label, weather_measurement_error: weatherNoise, results: Object.entries(tallies).map(([name, byM]) => summarize(name, byM)) };
}

async function geminiAlone(n, seed) {
  const ai = require("../src/ai");
  if (!ai.isConfigured()) return { skipped: "GEMINI_API_KEY is not set." };
  const r = rng(seed + 99);
  const tallies = {};
  for (let h = 0; h < n; h++) {
    const base = makeHousehold(r, 0);
    const idxs = [r.int(3, 10), r.int(14, 22)];
    for (const m of MAGNITUDES) {
      const bills = inject(base, idxs, m);
      const table = bills.map((b, i) => `${i},${b.period_start},${b.period_end},${Math.round(b.electricity_kwh)} kWh,$${b.current_charges.toFixed(2)}`).join("\n");
      let flags = [];
      try {
        const reply = await ai.askJson("You review household electricity bills for unusually high use that is NOT explained by normal seasonal changes. Reply with JSON only: {\"flagged_indices\":[numbers]}. Use an empty list if nothing is unusual.", `index,start,end,usage,charges\n${table}`);
        flags = (reply.flagged_indices || []).map(Number);
      } catch (e) { return { error: e.message }; }
      const t = ((tallies[m] ||= newTally()));
      bills.forEach((_, i) => {
        const truth = m > 0 && idxs.includes(i), flag = flags.includes(i);
        if (truth && flag) t.tp++; else if (truth) t.fn++; else if (flag) t.fp++; else t.tn++;
      });
    }
  }
  return { households: n, row: summarize("D. Gemini alone (raw bills, no weather)", tallies) };
}

(async () => {
  const started = Date.now();
  const scenarios = [
    runScenario("Exact weather data", 0, SEED),
    runScenario("Imperfect weather data (about 20% error in degree days)", 0.2, SEED + 1)
  ];
  let gemini = { skipped: "Not run. Re-run with --gemini 20 and GEMINI_API_KEY set to add this comparison." };
  if (GEMINI_N > 0) {
    gemini = await geminiAlone(GEMINI_N, SEED);
    if (gemini.row) scenarios[0].results.push(gemini.row);
  }
  const out = {
    generated: new Date().toISOString().slice(0, 10), seed: SEED, households_per_scenario: N, periods_per_household: 24,
    injected: "2 bills per household receive extra use of +20%, +40% or +60%; a 0% run measures false alarms on normal bills.",
    thresholds: { weather_and_seasonal_models: "flag when z >= 2.5 AND at least 10% above expected (leave-one-out)", whole_history_screen: "IQR fence (1.5x) or robust z >= 3" },
    simulation: "Daily temperature (seasonal + autocorrelated noise) drives baseload + cooling + heating electricity, with 5% random behaviour variation per bill. Synthetic data only.",
    limitations: [
      "Simulated households are simpler than real ones: no vacations, equipment changes or billing quirks.",
      "Only extra use spread across a whole bill is tested, not short spikes.",
      "Thresholds were fixed before running and were not tuned on these results.",
      "Real validation needs households where the cause of a high bill is independently known."
    ],
    gemini_alone: gemini.skipped ? { skipped: gemini.skipped } : gemini.error ? { error: gemini.error } : { households: gemini.households },
    scenarios, runtime_seconds: Number(((Date.now() - started) / 1000).toFixed(1))
  };
  fs.writeFileSync(path.join(__dirname, "..", "public", "validation_results.json"), JSON.stringify(out, null, 1));
  console.log(`Validation finished in ${out.runtime_seconds}s (${N} households x ${MAGNITUDES.length} runs x ${scenarios.length} scenarios)\n`);
  for (const sc of scenarios) {
    console.log(`== ${sc.scenario}`);
    console.log("detector".padEnd(34) + "recall +20%  +40%  +60%   false alarms   precision   F1");
    for (const row of sc.results) {
      const b = row.by_magnitude;
      console.log(row.detector.padEnd(34) + [b[20].recall_percent, b[40].recall_percent, b[60].recall_percent].map(v => String(v + "%").padStart(8)).join("") + String(b[0].false_alarm_percent_of_normal_bills + "%").padStart(14) + String((row.overall?.precision_percent ?? "-") + "%").padStart(12) + String((row.overall?.f1_percent ?? "-") + "%").padStart(8));
    }
    console.log();
  }
})();
