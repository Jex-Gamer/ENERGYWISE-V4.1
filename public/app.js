const $ = id => document.getElementById(id);
const chartInstances = {};
const WORKSPACE_KEY = "energywise_workspace_id_v1";
const CSV_KEY = "energywise_csv_backup_v1";
let workspaceId = localStorage.getItem(WORKSPACE_KEY);
if (!workspaceId) {
  workspaceId = crypto.randomUUID();
  localStorage.setItem(WORKSPACE_KEY, workspaceId);
}
function fmt(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  return Number(value).toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function showMessage(message, isError = false) {
  $("message").textContent = message;
  $("message").style.color = isError ? "#a33d31" : "#176b68";
}
async function api(url, options = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json", "X-Workspace-ID": workspaceId, ...(options.headers || {}) }, ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}
function drawChart(id, config) {
  if (chartInstances[id]) chartInstances[id].destroy();
  const canvas = $(id);
  if (!canvas || typeof Chart === "undefined") return;
  chartInstances[id] = new Chart(canvas, config);
}
function commonOptions(yTitle) {
  return { responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false }, plugins: { legend: { position: "bottom" } }, scales: { x: { ticks: { maxRotation: 55, minRotation: 0 } }, y: { beginAtZero: true, title: { display: true, text: yTitle } } } };
}
const GOOD = "#14b8a6", BAD = "#f43f5e", WARN = "#fb923c", LINE = "#4f46e5";
const money = v => (v === null || v === undefined ? "—" : `$${fmt(v, 0)}`);
function renderMetrics(data) {
  const s = data.summary, nb = data.next_bill, y = data.year_over_year;
  const sign = v => (v > 0 ? "+" : "");
  const big = [
    ["Total cost", money(s.total_charges), `over ${data.recordCount} bills · ${fmt(s.total_kwh, 0)} kWh`],
    ["Average bill", money(s.average_bill), `per period · $${fmt(s.average_cost_per_kwh, 3)}/kWh`],
    ["Next bill estimate", nb && nb.expected_cost !== null ? money(nb.expected_cost) : "—", nb && nb.low_cost !== null ? `likely ${money(nb.low_cost)} – ${money(nb.high_cost)}` : "needs about a year of bills"],
    ["Vs. a year ago", y && y.cost_change_percent !== null ? `${sign(y.cost_change_percent)}${fmt(y.cost_change_percent, 1)}%` : "—", y ? `cost · daily use ${sign(y.daily_use_change_percent)}${fmt(y.daily_use_change_percent, 1)}%` : "needs 13+ months of bills"]
  ];
  $("metrics").innerHTML = big.map(([label, value, note]) => `<article class="metric big"><span>${label}</span><strong>${value}</strong><small>${note}</small></article>`).join("");
  $("recordCount").textContent = `${data.recordCount} billing periods analyzed`;
}
function plainCostSummary(data) {
  const rows = data.chart_data, w = data.waste_summary;
  const high = rows.reduce((b, r) => (r.charges > b.charges ? r : b), rows[0]);
  const low = rows.reduce((b, r) => (r.charges < b.charges ? r : b), rows[0]);
  let text = `Highest: ${money(high.charges)} (${high.period_start}). Lowest: ${money(low.charges)} (${low.period_start}).`;
  if (w && w.flagged_periods.length) text += ` ${w.flagged_periods.length} period${w.flagged_periods.length > 1 ? "s" : ""} cost about ${money(w.excess_cost)} more than your weather explains.`;
  $("costSummary").textContent = text;
}
function renderCostChart(data) {
  const rows = data.chart_data, labels = rows.map(r => r.period_start);
  const hasExpected = rows.some(r => r.expected_cost !== null);
  const colors = rows.map(r => (r.weather_flagged || r.cost_flag ? BAD : r.price_flag ? WARN : GOOD));
  const typical = hasExpected ? rows.map(r => r.expected_cost) : rows.map(() => data.summary.average_bill);
  const options = commonOptions("Dollars per billing period");
  options.plugins.legend = { display: false };
  options.plugins.tooltip = { callbacks: {
    label: c => (c.dataset.type === "line" ? `${hasExpected ? "Typical for this period" : "Your average bill"}: $${fmt(c.parsed.y, 0)}` : `Cost: $${fmt(c.parsed.y, 0)}`),
    afterLabel: c => { const r = rows[c.dataIndex]; if (c.dataset.type === "line") return ""; const bits = [`${fmt(r.usage_kwh, 0)} kWh · ${r.billing_days} days`]; if (r.weather_flagged) bits.push(`Unusual: ${fmt(r.residual_percent, 0)}% above typical use`); if (r.cost_flag) bits.push(`Costs about $${fmt(r.cost_excess, 0)} more than typical`); if (r.price_flag) bits.push("Unusual price per kWh"); return bits; }
  } };
  drawChart("costPeriodChart", { type: "bar", data: { labels, datasets: [
    { type: "bar", label: "Cost", data: rows.map(r => r.charges), backgroundColor: colors, borderRadius: 4, order: 2 },
    { type: "line", label: "Typical", data: typical, borderColor: LINE, borderDash: [6, 5], borderWidth: 2, pointRadius: 0, tension: 0.2, order: 1, spanGaps: true }
  ] }, options });
}
function renderCharts(data) {
  const rows = data.chart_data, labels = rows.map(r => r.period_start);
  const small = yTitle => { const o = commonOptions(yTitle); o.plugins.legend = { display: false }; return o; };
  drawChart("usageChart", { type: "bar", data: { labels, datasets: [{ label: "kWh", data: rows.map(r => r.usage_kwh), backgroundColor: "#818cf8", borderRadius: 4 }] }, options: small("kWh") });
  drawChart("trendChart", { type: "line", data: { labels, datasets: [{ label: "Actual kWh/day", data: rows.map(r => r.daily_kwh), borderColor: "#22d3ee", backgroundColor: "#22d3ee", borderWidth: 2, tension: 0.15, pointRadius: 2 }, { label: "Trend", data: rows.map(r => r.regression_daily_kwh), borderColor: LINE, borderWidth: 2, borderDash: [6, 5], pointRadius: 0 }] }, options: (() => { const o = commonOptions("kWh/day"); return o; })() });
}
function renderPlainTrend(data) {
  const t = data.plain_trend;
  if (!t) { $("trendSummary").textContent = "Not enough data for a trend."; return; }
  $("trendSummary").textContent = `${t.change_per_year_kwh_per_day >= 0 ? "Rising" : "Falling"} ${fmt(Math.abs(t.change_per_year_kwh_per_day), 1)} kWh/day per year${t.change_per_year_percent === null ? "" : ` (${t.change_per_year_percent >= 0 ? "+" : ""}${fmt(t.change_per_year_percent, 1)}%)`} · R² ${fmt(t.r_squared, 2)}`;
}
function renderExpectedChart(data) {
  const rows = data.chart_data, eu = data.expected_use, labels = rows.map(r => r.period_start);
  const flagged = rows.map(r => r.weather_flagged);
  const has = rows.some(r => r.expected_daily_kwh !== null);
  const modelName = eu.model === "weather" ? "Weather-adjusted" : eu.model === "seasonal" ? "Time-of-year" : null;
  $("expectedSubtext").textContent = has
    ? `${modelName} model, explains ${fmt((eu.r_squared || 0) * 100, 0)}% of your ups and downs. The shaded band is the normal range; red dots are above it.${eu.model === "seasonal" ? " Add your city for a weather-adjusted version." : ""}`
    : (eu.note || "Not enough data yet. About 10 bills over a year, or 8 bills plus your city, are needed.");
  const lower = rows.map(r => (r.expected_daily_kwh === null ? null : Math.max(0, 2 * r.expected_daily_kwh - r.upper_daily_kwh)));
  const datasets = [];
  if (has) datasets.push(
    { label: "lower", data: lower, borderWidth: 0, pointRadius: 0, fill: false, order: 4 },
    { label: "Normal range", data: rows.map(r => r.upper_daily_kwh), borderWidth: 0, pointRadius: 0, fill: "-1", backgroundColor: "rgba(20,184,166,0.22)", order: 3 },
    { label: "Typical use", data: rows.map(r => r.expected_daily_kwh), borderColor: GOOD, borderWidth: 2, borderDash: [6, 5], tension: 0.15, pointRadius: 0, order: 2 }
  );
  datasets.push({ label: "Your actual use", data: rows.map(r => r.daily_kwh), borderColor: LINE, backgroundColor: LINE, borderWidth: 2, tension: 0.15, pointRadius: flagged.map(f => (f ? 7 : 3)), pointBackgroundColor: flagged.map(f => (f ? BAD : LINE)), pointBorderColor: flagged.map(f => (f ? BAD : LINE)), order: 1 });
  const o = commonOptions("kWh per day");
  o.plugins.legend = { position: "bottom", labels: { filter: item => item.text !== "lower" } };
  drawChart("expectedChart", { type: "line", data: { labels, datasets }, options: o });
}
function renderDeviationChart(data) {
  const rows = data.chart_data, labels = rows.map(r => r.period_start);
  const vals = rows.map(r => r.residual_percent);
  const o = commonOptions("% above or below typical");
  o.scales.y.beginAtZero = true;
  o.plugins.legend = { display: false };
  o.plugins.tooltip = { callbacks: { label: c => (c.parsed.y === null ? "No comparison" : `${c.parsed.y > 0 ? "+" : ""}${fmt(c.parsed.y, 1)}% vs typical`) } };
  drawChart("deviationChart", { type: "bar", data: { labels, datasets: [{ label: "% vs typical", data: vals, backgroundColor: rows.map(r => (r.weather_flagged ? BAD : GOOD)), borderRadius: 3 }] }, options: o });
}
function renderUnusual(data) {
  const w = data.waste_summary;
  $("unusualVerdict").textContent = w ? w.verdict : "";
  $("unusualVerdict").className = `verdict-line ${w ? w.level : ""}`;
}
/* ---------- Hidden-waste cards (shared by the Hidden Waste and Appliances tabs) ---------- */
const PROFILE_KEY = "energywise_profile_v1";
function getProfile() { try { return JSON.parse(localStorage.getItem(PROFILE_KEY) || "{}") || {}; } catch { return {}; } }
function saveProfile(p) { try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch { /* storage unavailable */ } }
function renderCardGrid(el, cards, scope) {
  el.innerHTML = cards.map(c => {
    const impact = c.impact_usd !== null && c.impact_usd !== undefined ? `<div class="wimpact"><strong>${money(c.impact_usd)}</strong><small>${escapeHtml(c.impact_note || "")}</small></div>` : "";
    const recs = (c.recommendations || []).map(r => `<li><b>${escapeHtml(r.action)}</b><span>${escapeHtml(r.why || "")}</span>${r.saves ? `<em class="saves">Saves ${escapeHtml(r.saves)}</em>` : ""}</li>`).join("");
    return `<article class="wcard sev-${escapeHtml(c.severity)}">
      <header><span class="wicon">${c.icon}</span><div class="wtitle"><span class="wtag">${escapeHtml(c.tag)}</span><h3>${escapeHtml(c.title)}</h3></div>${impact}</header>
      <div class="wsec"><h4>Your usage pattern</h4><p>${escapeHtml(c.pattern)}</p></div>
      <div class="wsec"><h4>Context</h4><p>${escapeHtml(c.context)}</p></div>
      ${recs ? `<div class="wsec"><h4>What to do</h4><ul class="recs">${recs}</ul></div>` : ""}
      <footer><span class="conf">Confidence: ${escapeHtml(c.confidence || "Moderate")}</span><button class="ask-btn" data-ask="${scope}" data-question="${escapeHtml(c.ask || c.title)}">Ask the AI</button></footer>
    </article>`;
  }).join("") || `<p class="subtext">Nothing to show yet.</p>`;
}
let cardsToken = 0;
async function loadWasteCards() {
  const token = ++cardsToken;
  try {
    const data = await api("/api/cards", { method: "POST", body: JSON.stringify({ scope: "waste", profile: getProfile() }) });
    if (token !== cardsToken) return;
    const s = data.summary;
    $("wasteBanner").innerHTML = `<div class="banner-main ${escapeHtml(s.level)}"><div class="banner-amount"><span>${s.hidden_waste_usd > 0 ? "Hidden waste found" : "Hidden waste"}</span><strong>${money(s.hidden_waste_usd)}</strong><small>${s.flagged} billing period${s.flagged === 1 ? "" : "s"}</small></div><p>${escapeHtml(s.verdict)}</p></div>`;
    renderCardGrid($("wasteCards"), data.cards, "waste");
  } catch (error) { if (token === cardsToken) { $("wasteCards").innerHTML = `<p class="subtext">${escapeHtml(error.message)}</p>`; } }
}
function initProfile() {
  const p = getProfile();
  document.querySelectorAll("[data-profile]").forEach(sel => {
    sel.value = p[sel.dataset.profile] || "";
    sel.addEventListener("change", () => {
      const next = getProfile();
      if (sel.value) next[sel.dataset.profile] = sel.value; else delete next[sel.dataset.profile];
      saveProfile(next);
      loadWasteCards();
      if (typeof refreshAppliances === "function") refreshAppliances();
      if (window.EnergyAI) window.EnergyAI.profileChanged();
    });
  });
}
function renderWaste(data) { $("weatherTip").hidden = data.expected_use.model === "weather"; loadWasteCards(); }
const LOC_KEY = "energywise_location_v1";
function showWeatherMessage(message, isError = false) {
  $("weatherMessage").textContent = message;
  $("weatherMessage").style.color = isError ? "#a33d31" : "#176b68";
}
async function applyLocation(query) {
  const result = await api("/api/weather/location", { method: "POST", body: JSON.stringify({ query }) });
  localStorage.setItem(LOC_KEY, query);
  showWeatherMessage(result.message);
  return result;
}
async function refresh() {
  const savedLocation = localStorage.getItem(LOC_KEY);
  if (savedLocation) $("locationInput").value = savedLocation;
  if (savedLocation) { try { await applyLocation(savedLocation); } catch (error) { showWeatherMessage(error.message, true); } }
  try {
    const data = await api("/api/analysis");
    renderMetrics(data); plainCostSummary(data); renderCostChart(data); renderCharts(data); renderPlainTrend(data);
    renderExpectedChart(data); renderDeviationChart(data); renderUnusual(data); renderWaste(data);
    showMessage("Analysis refreshed for this browser workspace.");
    if (window.EnergyAI) window.EnergyAI.notifyData("waste", `${data.recordCount}|${data.summary.total_kwh}|${data.weather_location || ""}|${data.expected_use.model}`);
  } catch (error) {
    $("recordCount").textContent = "No valid dataset loaded yet.";
    showMessage(error.message, true);
    $("wasteBanner").innerHTML = `<p class="verdict-line">Import at least 3 billing periods to run the waste scan.</p>`; $("wasteCards").innerHTML = "";
  }
  if (typeof refreshAppliances === "function") await refreshAppliances();
}
$("locationButton").addEventListener("click", async () => {
  const q = $("locationInput").value.trim();
  if (!q) return showWeatherMessage("Enter a city and state (for example Garner, NC) or a 5-digit ZIP.", true);
  $("locationButton").disabled = true; showWeatherMessage("Looking up weather…");
  try { await applyLocation(q); await refresh(); }
  catch (error) { showWeatherMessage(error.message, true); }
  finally { $("locationButton").disabled = false; }
});
$("locationInput").addEventListener("keydown", e => { if (e.key === "Enter") $("locationButton").click(); });
$("locationClear").addEventListener("click", async () => {
  try { await api("/api/weather", { method: "DELETE" }); localStorage.removeItem(LOC_KEY); $("locationInput").value = ""; showWeatherMessage("Weather location removed."); await refresh(); }
  catch (error) { showWeatherMessage(error.message, true); }
});

async function renderValidation() {
  const box = $("validationBody");
  try {
    const response = await fetch("validation_results.json");
    if (!response.ok) throw new Error("missing");
    const v = await response.json();
    const best = sc => sc.results.find(r => /Weather-adjusted/.test(r.detector));
    const exact = best(v.scenarios[0]), noisy = best(v.scenarios[1]);
    const stat = (value, label) => `<div class="acc-stat"><strong>${value}</strong><span>${label}</span></div>`;
    $("accuracySummary").textContent = `${exact.by_magnitude[40].recall_percent}% of unusual bills found · ${exact.by_magnitude[0].false_alarm_percent_of_normal_bills}% false alarms`;
    const rows = v.scenarios[0].results.map(r => `<tr${/Weather-adjusted/.test(r.detector) ? ' class="highlight-row"' : ""}><td>${escapeHtml(r.detector)}</td><td>${r.by_magnitude[40].recall_percent}%</td><td>${r.by_magnitude[0].false_alarm_percent_of_normal_bills}%</td></tr>`).join("");
    box.innerHTML = `<div class="acc-stats">${stat(exact.by_magnitude[40].recall_percent + "%", "of bills with +40% hidden use found")}${stat(exact.overall.precision_percent + "%", "of alerts were real")}${stat(exact.by_magnitude[0].false_alarm_percent_of_normal_bills + "%", "of normal bills wrongly flagged")}${stat(noisy.by_magnitude[40].recall_percent + "%", "found even with 20% weather error")}</div>
      <div class="table-wrap"><table><thead><tr><th>Method (${v.households_per_scenario} simulated homes)</th><th>Finds +40% use</th><th>False alarms</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="subtext">The weather-adjusted method is what ENERGYWISE uses when you enter a city or ZIP. Tested on simulated households with extra use secretly added to 2 of 24 bills; real homes are messier, so treat these as best-case numbers.</p>`;
  } catch { box.innerHTML = '<p class="subtext">Test results are not available.</p>'; }
}
$("validationBox").addEventListener("toggle", () => { Object.values(chartInstances).forEach(c => c.resize()); });
renderValidation();

function activateTab(tabId) {
  document.querySelectorAll(".tab-button").forEach(button => button.classList.toggle("active", button.dataset.tab === tabId));
  document.querySelectorAll(".tab-panel").forEach(panel => panel.classList.toggle("active", panel.id === tabId));
  Object.values(chartInstances).forEach(chart => chart.resize());
  if (window.EnergyAI) window.EnergyAI.onTab(tabId);
}
document.querySelectorAll(".tab-button").forEach(button => button.addEventListener("click", () => activateTab(button.dataset.tab)));
document.addEventListener("click", e => { const g = e.target.closest("[data-gotab]"); if (g) { e.preventDefault(); activateTab(g.dataset.gotab); window.scrollTo({ top: 0, behavior: "smooth" }); } });
async function checkServer() {
  try { await api("/api/health"); $("connection").textContent = "Server connected"; }
  catch { $("connection").textContent = "Server unavailable"; }
}
$("importButton").addEventListener("click", async () => {
  const file = $("csvFile").files[0];
  if (!file) return showMessage("Choose your CSV file first.", true);
  try {
    const csv = await file.text();
    const result = await api("/api/import", { method: "POST", body: JSON.stringify({ csv }) });
    localStorage.setItem(CSV_KEY, csv);
    showMessage(result.message); await refresh();
  } catch (error) { showMessage(error.message, true); }
});
$("demoButton").addEventListener("click", async () => {
  try {
    const response = await fetch("demo_dataset.csv");
    if (!response.ok) throw new Error("Could not load the demonstration dataset.");
    const csv = await response.text();
    await api("/api/bills", { method: "DELETE" });
    const result = await api("/api/import", { method: "POST", body: JSON.stringify({ csv }) });
    localStorage.setItem(CSV_KEY, csv);
    await loadApplianceCsvFromUrl("demo_appliances.csv");
    showMessage("Loaded 12 months of synthetic demonstration bills and a synthetic appliance list. These are not real household data.");
    await refresh();
  } catch (error) { showMessage(error.message, true); }
});
$("sampleButton").addEventListener("click", async () => {
  try {
    const response = await fetch("sample_data/my_energy_data.csv");
    if (!response.ok) throw new Error("Could not load the project energy data.");
    const csv = await response.text();
    await api("/api/bills", { method: "DELETE" });
    await api("/api/import", { method: "POST", body: JSON.stringify({ csv }) });
    localStorage.setItem(CSV_KEY, csv);
    await loadApplianceCsvFromUrl("sample_data/my_appliance_data.csv");
    showMessage("Loaded the project's own billing history and appliance list.");
    await refresh();
  } catch (error) { showMessage(error.message, true); }
});
$("refreshButton").addEventListener("click", refresh);
$("clearButton").addEventListener("click", async () => {
  if (!confirm("Delete all billing and appliance records stored by ENERGYWISE on this computer?")) return;
  try { const result = await api("/api/bills", { method: "DELETE" }); localStorage.removeItem(CSV_KEY); await clearAppliances(); showMessage(result.message); location.reload(); }
  catch (error) { showMessage(error.message, true); }
});
async function initialize() {
  try {
    await checkServer();
    const savedCsv = localStorage.getItem(CSV_KEY);
    if (savedCsv) {
      await api("/api/restore", { method: "POST", body: JSON.stringify({ csv: savedCsv }) });
    }
    if (typeof restoreAppliances === "function") await restoreAppliances();
    await refresh();
  } catch (error) {
    showMessage(error.message, true);
  }
}
// Wait for appliances.js and ai.js (deferred) before starting.
initProfile();
window.addEventListener("load", initialize);
