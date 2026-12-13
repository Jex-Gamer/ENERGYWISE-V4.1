try { process.loadEnvFile(); } catch { /* no .env file: use real environment variables */ }
const express = require("express");
const crypto = require("node:crypto");
const path = require("node:path");
const { parseBillsCsv } = require("./src/csv");
const { analyzeBills } = require("./src/analyzer");
const { parseAppliancesCsv, analyzeAppliances } = require("./src/appliances");
const ai = require("./src/ai");
const { createToolbox } = require("./src/agent");
const weather = require("./src/weather");
const cards = require("./src/cards");

const app = express();
const PORT = process.env.PORT || 3000;
// Each browser gets a separate workspace. Nothing is written to a shared server file.
// The browser keeps its own CSV locally and restores it after refresh/reconnect.
const workspaces = new Map();
const applianceSpaces = new Map();
const weatherSpaces = new Map(); // workspace id -> { location, daily }
const weatherCache = new Map();  // "query|start|end" -> { at, value }

app.disable("x-powered-by");
app.set("trust proxy", 1); // Render sits behind a proxy; needed for per-IP limits
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

function workspaceId(req, res) {
  const id = req.get("x-workspace-id") || "";
  if (!/^[a-f0-9-]{36}$/i.test(id)) {
    res.status(400).json({ error: "A valid browser workspace is required. Refresh the page and try again." });
    return null;
  }
  if (!workspaces.has(id)) workspaces.set(id, []);
  return id;
}

app.get("/api/health", (req, res) => {
  res.json({ ok: true, app: "ENERGYWISE", version: "3.0.0", mode: "isolated-browser-workspaces" });
});

app.get("/api/bills", (req, res) => {
  const id = workspaceId(req, res);
  if (id) res.json({ bills: workspaces.get(id) });
});

app.get("/api/analysis", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const bills = workspaces.get(id);
  if (bills.length < 3) return res.status(400).json({ error: "Load a demonstration dataset or import at least 3 valid billing records.", recordCount: bills.length });
  try { res.json({ ...analyzeBills(billsFor(id)), weather_location: weatherSpaces.get(id)?.location?.name || null }); }
  catch (error) { res.status(400).json({ error: error.message }); }
});

app.post("/api/import", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const csv = req.body && req.body.csv;
  if (typeof csv !== "string" || !csv.trim()) return res.status(400).json({ error: "No CSV text was received." });
  try {
    const incoming = parseBillsCsv(csv);
    if (incoming.length < 3) return res.status(400).json({ error: "The CSV must contain at least 3 valid bill rows." });
    const existing = workspaces.get(id);
    const byPeriod = new Map(existing.map(b => [`${b.period_start}|${b.period_end}`, b]));
    for (const bill of incoming) byPeriod.set(`${bill.period_start}|${bill.period_end}`, bill);
    const merged = [...byPeriod.values()].sort((a, b) => a.period_start.localeCompare(b.period_start));
    workspaces.set(id, merged);
    res.json({ message: `Imported ${incoming.length} rows into this browser workspace. ${merged.length} unique billing periods are available.`, imported: incoming.length, totalRecords: merged.length });
  } catch (error) { res.status(400).json({ error: error.message }); }
});

app.post("/api/restore", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const csv = req.body && req.body.csv;
  if (typeof csv !== "string" || !csv.trim()) return res.json({ restored: false, totalRecords: 0 });
  try {
    const bills = parseBillsCsv(csv);
    if (bills.length < 3) return res.json({ restored: false, totalRecords: 0 });
    workspaces.set(id, bills.sort((a, b) => a.period_start.localeCompare(b.period_start)));
    res.json({ restored: true, totalRecords: bills.length });
  } catch { res.json({ restored: false, totalRecords: 0 }); }
});

app.delete("/api/bills", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  workspaces.set(id, []);
  res.json({ message: "This browser workspace was cleared." });
});


function billsFor(id) { return weather.applyWeather(workspaces.get(id) || [], weatherSpaces.get(id)); }

/* ---------- Weather (optional, makes waste detection far more accurate) ---------- */

app.post("/api/weather/location", async (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const bills = workspaces.get(id) || [];
  if (bills.length < 3) return res.status(400).json({ error: "Load your billing data first, then set the location." });
  try {
    const query = String(req.body?.query || "").trim();
    const { start, end } = weather.dateRange(bills);
    const key = `${query.toLowerCase()}|${start}|${end}`;
    let cached = weatherCache.get(key);
    if (!cached || Date.now() - cached.at > 6 * 3600 * 1000) {
      const loc = await weather.resolveLocation(query);
      const daily = await weather.fetchDailyTemps(loc.latitude, loc.longitude, start, end);
      cached = { at: Date.now(), value: { location: loc, daily } };
      weatherCache.set(key, cached);
      if (weatherCache.size > 50) weatherCache.delete(weatherCache.keys().next().value);
    }
    weatherSpaces.set(id, cached.value);
    const matched = weather.applyWeather(bills, cached.value).filter(b => Number.isFinite(b.cooling_degree_days)).length;
    res.json({ location: cached.value.location.name, periodsWithWeather: matched, totalPeriods: bills.length, message: `Matched weather for ${matched} of ${bills.length} billing periods near ${cached.value.location.name}.` });
  } catch (error) {
    res.status(error instanceof weather.WeatherError ? 400 : 500).json({ error: error instanceof weather.WeatherError ? error.message : "Could not load weather data." });
  }
});

app.delete("/api/weather", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  weatherSpaces.delete(id);
  res.json({ message: "Weather location removed." });
});

/* ---------- Appliance data ---------- */

function basisFrom(value) { return value === "monthly" ? "monthly" : "annual"; }

app.post("/api/appliances/import", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const csv = req.body && req.body.csv;
  if (typeof csv !== "string" || !csv.trim()) return res.status(400).json({ error: "No appliance CSV text was received." });
  try {
    const rows = parseAppliancesCsv(csv);
    applianceSpaces.set(id, rows);
    res.json({ message: `Imported ${rows.length} appliance${rows.length === 1 ? "" : "s"} into this browser workspace.`, imported: rows.length });
  } catch (error) { res.status(400).json({ error: error.message }); }
});

app.post("/api/appliances/restore", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const csv = req.body && req.body.csv;
  try {
    const rows = typeof csv === "string" && csv.trim() ? parseAppliancesCsv(csv) : [];
    if (rows.length) applianceSpaces.set(id, rows);
    res.json({ restored: rows.length > 0, totalRecords: rows.length });
  } catch { res.json({ restored: false, totalRecords: 0 }); }
});

app.get("/api/appliances", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const rows = applianceSpaces.get(id) || [];
  if (!rows.length) return res.status(400).json({ error: "Load appliance data to see appliance results.", recordCount: 0 });
  try {
    const bills = billsFor(id);
    const endUse = bills.length >= 3 ? analyzeBills(bills).expected_use.end_use : null;
    res.json(analyzeAppliances(rows, bills, basisFrom(req.query.basis), endUse));
  }
  catch (error) { res.status(400).json({ error: error.message }); }
});

app.delete("/api/appliances", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  applianceSpaces.set(id, []);
  res.json({ message: "Appliance data for this browser workspace was cleared." });
});

/* ---------- Hidden-waste cards (rule-based, no AI needed) ---------- */
app.post("/api/cards", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const scope = req.body?.scope === "appliances" ? "appliances" : "waste";
  const built = aiContext(id, scope, basisFrom(req.body?.basis), req.body?.profile);
  if (built.error) return res.status(400).json({ error: built.error });
  const profile = cards.cleanProfile(req.body?.profile);
  try {
    const bills = billsFor(id);
    const analysis = bills.length >= 3 ? analyzeBills(bills) : null;
    const rows = applianceSpaces.get(id) || [];
    const appliances = rows.length ? analyzeAppliances(rows, bills, basisFrom(req.body?.basis), analysis?.expected_use?.end_use || null) : null;
    const toolbox = createToolbox({ analysis, appliances });
    res.json(scope === "appliances" ? cards.buildApplianceCards({ appliances, analysis, toolbox, profile }) : cards.buildWasteCards({ analysis, appliances, toolbox, profile }));
  } catch (error) { console.error("cards failed:", error); res.status(500).json({ error: "Could not build the cards." }); }
});

/* ---------- AI feedback (Google AI Studio / Gemini) ---------- */

const AI_WINDOW_MS = 10 * 60 * 1000;
const AI_PER_WORKSPACE = Number(process.env.AI_LIMIT_PER_WORKSPACE || 15);
const AI_PER_IP = Number(process.env.AI_LIMIT_PER_IP || 40);
const AI_PER_DAY = Number(process.env.AI_DAILY_LIMIT || 400);
const aiHits = new Map();
let aiDay = { key: "", count: 0 };
setInterval(() => {
  const now = Date.now();
  for (const [key, times] of aiHits) { const kept = times.filter(t => now - t < AI_WINDOW_MS); kept.length ? aiHits.set(key, kept) : aiHits.delete(key); }
}, 60000).unref();

function aiAllowed(req, res, id) {
  const now = Date.now(), today = new Date().toISOString().slice(0, 10);
  if (aiDay.key !== today) aiDay = { key: today, count: 0 };
  if (aiDay.count >= AI_PER_DAY) { res.status(429).json({ error: "This demo has reached its daily AI limit. Try again tomorrow." }); return false; }
  const keys = [[`ws:${id}`, AI_PER_WORKSPACE], [`ip:${req.ip}`, AI_PER_IP]];
  const recent = keys.map(([key]) => (aiHits.get(key) || []).filter(t => now - t < AI_WINDOW_MS));
  if (recent.some((times, i) => times.length >= keys[i][1])) { res.status(429).json({ error: "Too many AI requests in a short time. Please wait a few minutes and try again." }); return false; }
  keys.forEach(([key], i) => aiHits.set(key, [...recent[i], now]));
  aiDay.count++;
  return true;
}

function aiContext(id, scope, basis, profile) {
  const bills = billsFor(id);
  const rows = applianceSpaces.get(id) || [];
  const analysis = bills.length >= 3 ? analyzeBills(bills) : null;
  const appliances = rows.length ? analyzeAppliances(rows, bills, basis, analysis?.expected_use?.end_use || null) : null;
  if (scope === "appliances" && !appliances) return { error: "Load appliance data first, then ask for AI feedback." };
  if (scope !== "appliances" && !analysis) return { error: "Load at least 3 billing periods first, then ask for AI feedback." };
  const location = weatherSpaces.get(id)?.location?.name || null;
  const toolbox = createToolbox({ analysis, appliances });
  const ctx = ai.buildContext({ analysis, appliances, location });
  // Savings are computed here, in code, so the AI quotes numbers that can be fact-checked rather than inventing them.
  if (ctx.electric_bills) {
    const what = {};
    const cool = toolbox.execute({ name: "estimate_savings", args: { action: "raise_cooling_setpoint_f", amount: 3 } });
    const heat = toolbox.execute({ name: "estimate_savings", args: { action: "lower_heating_setpoint_f", amount: 3 } });
    if (!cool.error) what.raise_cooling_setpoint_3f = { kwh_per_year_range: cool.kwh_per_year_range, cost_per_year_range_usd: cool.cost_per_year_range_usd };
    if (!heat.error) what.lower_heating_setpoint_3f = { kwh_per_year_range: heat.kwh_per_year_range, cost_per_year_range_usd: heat.cost_per_year_range_usd };
    const ao = analysis.waste_summary?.always_on_cost_per_year;
    if (ao) what.cut_always_on_load_10_percent = { cost_per_year_usd: Math.round(ao * 0.1) };
    ctx.electric_bills.savings_what_ifs = what;
    ctx.electric_bills.waste_scan = analysis.waste_summary;
  }
  if (ctx.appliance_inventory) {
    ctx.appliance_inventory.savings_what_ifs = appliances.appliances.slice(0, 8).map(a => {
      const r = toolbox.execute({ name: "estimate_savings", args: { action: "remove_appliance", appliance: a.appliance } });
      return r.error ? null : { appliance: r.appliance, kwh_per_year: r.kwh_per_year, cost_per_year_usd: r.cost_per_year_usd };
    }).filter(Boolean);
  }
  const clean = cards.cleanProfile(profile);
  if (Object.keys(clean).length) ctx.household_profile = clean;
  try {
    const built = scope === "appliances" && appliances ? cards.buildApplianceCards({ appliances, analysis, toolbox, profile: clean }) : analysis ? cards.buildWasteCards({ analysis, appliances, toolbox, profile: clean }) : null;
    if (built) ctx.hidden_waste_cards = built.cards.map(c => ({ tag: c.tag, title: c.title, impact_usd: c.impact_usd === null ? null : Math.round(c.impact_usd), pattern: c.pattern, context: c.context, recommendations: c.recommendations.map(r => ({ action: r.action, saves: r.saves })) }));
  } catch (error) { console.error("cards failed:", error.message); }
  return { ctx, toolbox };
}

function sendAiError(res, error) {
  if (error instanceof ai.AiError) return res.status(error.status).json({ error: error.message });
  console.error("AI request failed:", error.message);
  res.status(500).json({ error: "Something went wrong while generating AI feedback." });
}

const SCOPES = new Set(["waste", "appliances", "overview"]);

app.get("/api/ai/status", (req, res) => res.json({ configured: ai.isConfigured(), model: ai.model() }));

// Finished reports are cached for a few hours per workspace and data fingerprint, so reopening a tab
// is instant and does not use any Gemini quota.
const reportCache = new Map();
const REPORT_TTL_MS = 6 * 3600 * 1000;

app.post("/api/ai/feedback", async (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  if (!ai.isConfigured()) return res.status(503).json({ error: ai.NOT_CONFIGURED_MESSAGE, code: "not_configured" });
  const scope = SCOPES.has(req.body?.scope) ? req.body.scope : "overview";
  const built = aiContext(id, scope, basisFrom(req.body?.basis), req.body?.profile);
  if (built.error) return res.status(400).json({ error: built.error });
  const key = `${id}|${scope}|${crypto.createHash("sha1").update(JSON.stringify(built.ctx)).digest("hex")}`;
  const hit = reportCache.get(key);
  if (hit && !req.body?.refresh && Date.now() - hit.at < REPORT_TTL_MS) return res.json({ report: hit.report, model: hit.model, ms: 0, cached: true });
  if (!aiAllowed(req, res, id)) return;
  const started = Date.now();
  try {
    const report = await ai.generateReport(scope, built.ctx);
    const ms = Date.now() - started;
    reportCache.set(key, { at: Date.now(), report, model: ai.model() });
    if (reportCache.size > 200) reportCache.delete(reportCache.keys().next().value);
    console.log(`AI report (${scope}) ${ms} ms via ${ai.model()}`);
    res.json({ report, model: ai.model(), ms });
  } catch (error) { sendAiError(res, error); }
});

app.post("/api/ai/chat", async (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  if (!ai.isConfigured()) return res.status(503).json({ error: ai.NOT_CONFIGURED_MESSAGE, code: "not_configured" });
  const scope = SCOPES.has(req.body?.scope) ? req.body.scope : "overview";
  const messages = Array.isArray(req.body?.messages) ? req.body.messages
    .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string" && m.text.trim())
    .map(m => ({ role: m.role, text: m.text.trim().slice(0, 1500) })) : [];
  if (!messages.length) return res.status(400).json({ error: "Type a question first." });
  const built = aiContext(id, scope, basisFrom(req.body?.basis), req.body?.profile);
  if (built.error) return res.status(400).json({ error: built.error });
  if (!aiAllowed(req, res, id)) return;

  // Stream newline-delimited JSON events so the first words appear immediately.
  res.status(200).set({ "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
  res.flushHeaders?.();
  const emit = event => { if (!res.writableEnded) res.write(JSON.stringify(event) + "\n"); };
  const started = Date.now();
  let firstWord = null;
  try {
    await ai.chat(scope, built.ctx, messages, built.toolbox, event => { if (event.type === "delta" && firstWord === null) firstWord = Date.now() - started; emit(event); });
    const ms = Date.now() - started;
    console.log(`AI chat (${scope}) first word ${firstWord} ms, total ${ms} ms via ${ai.model()}`);
    emit({ type: "done", model: ai.model(), ms, first_word_ms: firstWord });
  } catch (error) {
    if (!(error instanceof ai.AiError)) console.error("AI chat failed:", error.message);
    emit({ type: "error", message: error instanceof ai.AiError ? error.message : "Something went wrong while generating the answer." });
  }
  res.end();
});

app.listen(PORT, "0.0.0.0", () => console.log(`ENERGYWISE is running on port ${PORT}`));
