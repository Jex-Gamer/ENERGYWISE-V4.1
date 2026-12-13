/* Appliance tab: import, analysis rendering, charts. Uses helpers from app.js. */
const APPLIANCE_KEY = "energywise_appliance_csv_backup_v1";
const BASIS_KEY = "energywise_appliance_basis_v1";

function getBasis() { return "annual"; }
function showApplianceMessage(message, isError = false) {
  $("applianceMessage").textContent = message;
  $("applianceMessage").style.color = isError ? "#a33d31" : "#176b68";
}

async function importApplianceCsv(csv) {
  const result = await api("/api/appliances/import", { method: "POST", body: JSON.stringify({ csv }) });
  localStorage.setItem(APPLIANCE_KEY, csv);
  return result;
}
async function loadApplianceCsvFromUrl(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not load the appliance sample file.");
  return importApplianceCsv(await response.text());
}
async function restoreAppliances() {
  const saved = localStorage.getItem(APPLIANCE_KEY);
  if (saved) await api("/api/appliances/restore", { method: "POST", body: JSON.stringify({ csv: saved }) });
}
async function clearAppliances() {
  await api("/api/appliances", { method: "DELETE" });
  localStorage.removeItem(APPLIANCE_KEY);
}

const pct = v => (v === null || v === undefined ? "—" : `${fmt(v * 100, 1)}%`);
const STATUS_TEXT = { above: ["Above typical", "flag"], within: ["Within typical", "normal"], below: ["Below typical", "muted"], unknown: ["No reference", "muted"] };

function renderApplianceMetrics(d) {
  const s = d.summary;
  const items = [
    ["Tracked appliance use", fmt(s.tracked_annual_kwh, 0), "kWh per year (listed appliances)"],
    ["Household total", s.household_annual_kwh === null ? "—" : fmt(s.household_annual_kwh, 0), "kWh per year (from your bills)"],
    ["Share explained", pct(s.tracked_share_of_household), "of household use is in your list"],
    ["Tracked cost", s.tracked_annual_cost === null ? "—" : `$${fmt(s.tracked_annual_cost, 0)}`, "per year at your average rate"]
  ];
  $("applianceMetrics").innerHTML = items.map(([l, v, u]) => `<article class="metric"><span>${l}</span><strong>${v}</strong><small>${u}</small></article>`).join("");
}

function renderApplianceCharts(d) {
  const rows = d.appliances;
  const labels = rows.map(r => (r.quantity > 1 ? `${r.appliance} ×${r.quantity}` : r.appliance));
  const typLow = rows.map(r => (r.typical ? r.typical.low * r.quantity : null));
  const typHigh = rows.map(r => (r.typical ? r.typical.high * r.quantity : null));
  drawChart("applianceChart", {
    type: "bar",
    data: {
      labels,
      datasets: [
        { type: "bar", label: "Your rated kWh/year", data: rows.map(r => r.annual_kwh), borderWidth: 1 },
        { type: "line", label: "Typical low", data: typLow, showLine: false, pointStyle: "triangle", pointRadius: 7, borderWidth: 2 },
        { type: "line", label: "Typical high", data: typHigh, showLine: false, pointStyle: "rectRot", pointRadius: 7, borderWidth: 2 }
      ]
    },
    options: commonOptions("kWh per year")
  });

  const b = d.breakdown;
  if (b) {
    const slices = [...rows.map(r => [r.appliance, r.annual_kwh]), ["Other always-on load (not listed)", b.other_baseload_kwh], ["Weather-driven load (heating/cooling)", b.seasonal_kwh]].filter(([, v]) => v > 0);
    drawChart("breakdownChart", {
      type: "doughnut",
      data: { labels: slices.map(s => s[0]), datasets: [{ data: slices.map(s => Math.round(s[1])), borderWidth: 1 }] },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom" }, tooltip: { callbacks: { label: c => `${c.label}: ${fmt(c.parsed, 0)} kWh/yr` } } } }
    });
  } else {
    const slices = rows.map(r => [r.appliance, r.annual_kwh]);
    drawChart("breakdownChart", {
      type: "doughnut",
      data: { labels: slices.map(s => s[0]), datasets: [{ data: slices.map(s => Math.round(s[1])), borderWidth: 1 }] },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom" } } }
    });
  }
}

function applianceCheck(a) {
  if (a.watts_status === "above") return ["Hours don't match rating", "flag"];
  if (a.status === "above") return ["Above typical", "flag"];
  if (a.status === "unknown" && a.watts_status === "unknown") return ["No reference", "muted"];
  if (a.status === "below" || a.watts_status === "below") return ["Below typical", "muted"];
  return ["Looks plausible", "normal"];
}
function renderApplianceTable(d) {
  const head = ["Appliance", "Qty", "kWh/year (total)", "Typical kWh/yr (each)", "% of home", "Cost/year", "Check"];
  const body = d.appliances.map(a => {
    const [label, cls] = applianceCheck(a);
    const tw = a.typical ? `${a.typical.low.toLocaleString()}–${a.typical.high.toLocaleString()}` : "—";
    return `<tr><td>${escapeHtml(a.appliance)}</td><td>${a.quantity}</td><td>${fmt(a.annual_kwh, 0)}</td><td>${tw}</td><td>${pct(a.share_of_household)}</td><td>${a.annual_cost === null ? "—" : "$" + fmt(a.annual_cost, 0)}</td><td class="${cls}">${label}</td></tr>`;
  }).join("");
  $("applianceTable").innerHTML = `<table><thead><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table>`;
}

async function refreshAppliances() {
  try {
    const data = await api(`/api/appliances?basis=${getBasis()}`);
    const cardData = await api("/api/cards", { method: "POST", body: JSON.stringify({ scope: "appliances", profile: getProfile() }) });
    $("applianceEmpty").hidden = true;
    $("applianceResults").hidden = false;
    $("applianceAssumption").textContent = data.assumption + " " + (data.breakdown?.method || "") + (data.household ? "" : " Load billing data too to compare against your whole-home use.");
    renderApplianceTable(data); renderCardGrid($("applianceCards"), cardData.cards, "appliances");
    if (window.EnergyAI) window.EnergyAI.notifyData("appliances", `${data.applianceCount}|${data.summary.tracked_annual_kwh}|${data.household?.annual_kwh ?? ""}|${JSON.stringify(getProfile())}`);
  } catch (error) {
    $("applianceResults").hidden = true;
    $("applianceEmpty").hidden = false;
  }
}

$("applianceImportButton").addEventListener("click", async () => {
  const file = $("applianceFile").files[0];
  if (!file) return showApplianceMessage("Choose your appliance CSV file first.", true);
  try {
    const result = await importApplianceCsv(await file.text());
    showApplianceMessage(result.message);
    await refreshAppliances();
  } catch (error) { showApplianceMessage(error.message, true); }
});
