// Expected-use model: "how much electricity should this household have used in this
// billing period, given the weather (or, without weather, the time of year)?"
//
// Each period is compared with a prediction made WITHOUT that period (leave-one-out), so
// an unusual bill cannot pull the model toward itself and hide. A period is flagged only when
// it is both statistically unusual (z-score) and large enough to matter (percent above).

const mean = v => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : null);
const median = v => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (v, p = 2) => (v === null || v === undefined || !Number.isFinite(v) ? null : Number(v.toFixed(p)));

const DEFAULTS = { zThreshold: 2.5, minPercent: 10, scaleFloorShare: 0.04 };

/* ---------- small linear algebra ---------- */

function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

// Weighted least squares. `cols` lists which design columns are active; returns full-length coef.
function wls(X, y, w, cols) {
  const k = cols.length;
  const A = Array.from({ length: k }, () => new Array(k).fill(0));
  const b = new Array(k).fill(0);
  for (let i = 0; i < X.length; i++) {
    for (let a = 0; a < k; a++) {
      b[a] += w[i] * X[i][cols[a]] * y[i];
      for (let c = 0; c < k; c++) A[a][c] += w[i] * X[i][cols[a]] * X[i][cols[c]];
    }
  }
  for (let a = 0; a < k; a++) A[a][a] += 1e-9;
  const sol = solve(A, b);
  if (!sol) return null;
  const coef = new Array(X[0].length).fill(0);
  cols.forEach((c, i) => { coef[c] = sol[i]; });
  return coef;
}

// Physical constraint: heating/cooling response cannot be negative. Drop offending columns and refit.
function fitConstrained(X, y, w, physicalCols) {
  let cols = X[0].map((_, i) => i);
  for (let guard = 0; guard < 4; guard++) {
    const coef = wls(X, y, w, cols);
    if (!coef) return null;
    const bad = cols.filter(c => physicalCols.includes(c) && coef[c] < 0);
    if (!bad.length) return coef;
    cols = cols.filter(c => !bad.includes(c));
  }
  return wls(X, y, w, cols);
}

const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

/* ---------- design matrices ---------- */

const dayOfYear = d => {
  const t = new Date(`${d}T00:00:00Z`).getTime();
  return (t - Date.UTC(new Date(t).getUTCFullYear(), 0, 0)) / 86400000;
};
const midpoint = b => {
  const s = new Date(`${b.period_start}T00:00:00Z`).getTime(), e = new Date(`${b.period_end}T00:00:00Z`).getTime();
  return new Date((s + e) / 2).toISOString().slice(0, 10);
};

function hasWeather(b) { return Number.isFinite(b.cooling_degree_days) && Number.isFinite(b.heating_degree_days); }

function weatherRow(b) {
  return [1, b.cooling_degree_days / b.billing_days, b.heating_degree_days / b.billing_days];
}
function seasonalRow(b) {
  const a = (2 * Math.PI * dayOfYear(midpoint(b))) / 365.25;
  return [1, Math.sin(a), Math.cos(a)];
}

/* ---------- main entry ---------- */

function fitExpectedUse(enriched, options = {}) {
  const opt = { ...DEFAULTS, ...options };
  const n = enriched.length;
  const withWeather = enriched.filter(hasWeather);
  const spanDays = n ? (new Date(`${enriched[n - 1].period_end}T00:00:00Z`) - new Date(`${enriched[0].period_start}T00:00:00Z`)) / 86400000 : 0;

  let model = "none", rowFn = null, physical = [], usable = [];
  if (withWeather.length >= 8 && withWeather.length >= n * 0.8) { model = "weather"; rowFn = weatherRow; physical = [1, 2]; usable = enriched.map(hasWeather); }
  else if (n >= 10 && spanDays >= 300) { model = "seasonal"; rowFn = seasonalRow; usable = enriched.map(() => true); }
  if (model === "none") return { model, rows: enriched.map(() => null), note: "Not enough data for an expected-use model (needs 8+ periods with weather, or 10+ periods spanning about a year)." };

  const idx = usable.map((u, i) => (u ? i : -1)).filter(i => i >= 0);
  const X = idx.map(i => rowFn(enriched[i]));
  const y = idx.map(i => enriched[i].daily_kwh);
  const w = idx.map(i => enriched[i].billing_days);

  const full = fitConstrained(X, y, w, physical);
  if (!full) return { model: "none", rows: enriched.map(() => null), note: "The expected-use model could not be fitted to this data." };

  // Leave-one-out prediction for every usable period.
  const loo = new Map();
  idx.forEach((orig, k) => {
    const Xk = X.filter((_, j) => j !== k), yk = y.filter((_, j) => j !== k), wk = w.filter((_, j) => j !== k);
    const c = fitConstrained(Xk, yk, wk, physical) || full;
    loo.set(orig, Math.max(0.1, dot(c, X[k])));
  });
  const resid = idx.map(i => enriched[i].daily_kwh - loo.get(i));
  const mad = median(resid.map(r => Math.abs(r - median(resid))));
  const scale = Math.max(1.4826 * mad, opt.scaleFloorShare * mean(y));

  const rows = enriched.map((b, i) => {
    if (!loo.has(i)) return null;
    const expected = loo.get(i);
    const diff = b.daily_kwh - expected;
    const z = diff / scale;
    const pct = (diff / expected) * 100;
    return {
      expected_daily_kwh: round(expected), upper_daily_kwh: round(expected + Math.max(opt.zThreshold * scale, (opt.minPercent / 100) * expected)), actual_daily_kwh: round(b.daily_kwh), residual_kwh_per_day: round(diff),
      residual_percent: round(pct, 1), z_score: round(z, 2),
      excess_kwh: round(Math.max(0, diff) * b.billing_days),
      flagged: z >= opt.zThreshold && pct >= opt.minPercent,
      direction: diff >= 0 ? "above" : "below"
    };
  });

  // In-sample fit quality (weighted R²).
  const wsum = w.reduce((s, v) => s + v, 0);
  const ybar = y.reduce((s, v, i) => s + v * w[i], 0) / wsum;
  const sst = y.reduce((s, v, i) => s + w[i] * (v - ybar) ** 2, 0);
  const sse = y.reduce((s, v, i) => s + w[i] * (v - dot(full, X[i])) ** 2, 0);

  const out = { model, rows, scale_kwh_per_day: round(scale), r_squared: sst > 0 ? round(1 - sse / sst, 3) : null, n_periods_used: idx.length, coefficients: null, end_use: null, _fit: { full, rowFn } };

  if (model === "weather") {
    const [b0, cool, heat] = full;
    out.coefficients = { baseload_kwh_per_day: round(b0), cooling_kwh_per_day_per_cdd: round(cool, 3), heating_kwh_per_day_per_hdd: round(heat, 3) };
    const days = idx.reduce((s, i) => s + enriched[i].billing_days, 0);
    const cdd = idx.reduce((s, i) => s + enriched[i].cooling_degree_days, 0);
    const hdd = idx.reduce((s, i) => s + enriched[i].heating_degree_days, 0);
    const base = b0 * days, cl = cool * cdd, ht = heat * hdd, total = base + cl + ht;
    if (total > 0) out.end_use = {
      baseload_percent: round((base / total) * 100, 1), cooling_percent: round((cl / total) * 100, 1), heating_percent: round((ht / total) * 100, 1),
      per_year_kwh: { baseload: round((base / days) * 365, 0), cooling: round((cl / days) * 365, 0), heating: round((ht / days) * 365, 0) },
      note: "Model-based split of electricity into weather-independent baseload, cooling and heating. An estimate from billing totals and weather, not a measurement."
    };
  }
  out.thresholds = { z: opt.zThreshold, min_percent: opt.minPercent };
  return out;
}

// Next-bill estimate using typical weather for that calendar month from the household's own history.
function forecastNext(enriched, fit) {
  if (!fit || fit.model === "none" || !enriched.length) return null;
  const last = enriched[enriched.length - 1];
  const days = Math.round(median(enriched.map(b => b.billing_days)));
  const start = new Date(new Date(`${last.period_end}T00:00:00Z`).getTime() + 86400000);
  const end = new Date(start.getTime() + (days - 1) * 86400000);
  const nextB = { period_start: start.toISOString().slice(0, 10), period_end: end.toISOString().slice(0, 10), billing_days: days };
  const mid = midpoint(nextB);
  let expected;
  if (fit.model === "weather") {
    const m = new Date(`${mid}T00:00:00Z`).getUTCMonth();
    const same = enriched.filter(b => hasWeather(b) && new Date(`${midpoint(b)}T00:00:00Z`).getUTCMonth() === m);
    if (!same.length) return null;
    const cdd = mean(same.map(b => b.cooling_degree_days / b.billing_days)), hdd = mean(same.map(b => b.heating_degree_days / b.billing_days));
    expected = dot(fit._fit.full, [1, cdd, hdd]);
  } else expected = dot(fit._fit.full, seasonalRow(nextB));
  expected = Math.max(0.1, expected);
  const rate = median(enriched.slice(-6).map(b => b.cost_per_kwh).filter(Number.isFinite));
  const band = 1.5 * fit.scale_kwh_per_day * days;
  const kwh = expected * days;
  return {
    period_start: nextB.period_start, period_end: nextB.period_end, days,
    expected_daily_kwh: round(expected), expected_kwh: round(kwh, 0), low_kwh: round(Math.max(0, kwh - band), 0), high_kwh: round(kwh + band, 0),
    rate_per_kwh: round(rate, 4), expected_cost: rate ? round(kwh * rate, 0) : null, low_cost: rate ? round(Math.max(0, kwh - band) * rate, 0) : null, high_cost: rate ? round((kwh + band) * rate, 0) : null,
    method: fit.model === "weather" ? "Weather-adjusted: typical weather for that month in your own history" : "Seasonal pattern fitted to your own bills"
  };
}

// Bills whose price per kWh is far from the household's usual price.
function rateOutliers(enriched, tolerance = 0.35) {
  const rates = enriched.map(b => b.cost_per_kwh).filter(Number.isFinite);
  const m = median(rates);
  if (!m) return [];
  return enriched.filter(b => Number.isFinite(b.cost_per_kwh) && Math.abs(b.cost_per_kwh - m) / m >= tolerance)
    .map(b => ({ period_start: b.period_start, period_end: b.period_end, cost_per_kwh: round(b.cost_per_kwh, 4), typical_cost_per_kwh: round(m, 4), percent_off: round(((b.cost_per_kwh - m) / m) * 100, 0), charges: round(b.current_charges), kwh: round(b.electricity_kwh, 0) }));
}

module.exports = { fitExpectedUse, forecastNext, rateOutliers, hasWeather, midpoint, DEFAULTS };
