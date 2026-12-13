// Weather matching for billing periods. Uses Open-Meteo (free, no API key) for historical daily
// temperatures. Only the place name/ZIP is sent to the geocoder; no bill data leaves the server here.

const GEO_BASE = (process.env.GEOCODE_BASE_URL || "https://geocoding-api.open-meteo.com").replace(/\/$/, "");
const ZIP_BASE = (process.env.ZIP_BASE_URL || "https://api.zippopotam.us").replace(/\/$/, "");
const ARCHIVE_BASE = (process.env.WEATHER_BASE_URL || "https://archive-api.open-meteo.com").replace(/\/$/, "");
const BALANCE_F = 65;

const STATES = { AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming" };

class WeatherError extends Error {}

async function getJson(url) {
  let res;
  try { res = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { Accept: "application/json" } }); }
  catch { throw new WeatherError("Could not reach the weather service. Please try again in a moment."); }
  if (!res.ok) throw new WeatherError(`The weather service returned an error (${res.status}).`);
  try { return await res.json(); } catch { throw new WeatherError("The weather service sent an unreadable response."); }
}

async function resolveLocation(queryRaw) {
  const query = String(queryRaw || "").trim().slice(0, 80);
  if (query.length < 2) throw new WeatherError("Enter a city and state (for example Garner, NC) or a 5-digit ZIP code.");
  if (/^\d{5}$/.test(query)) {
    const data = await getJson(`${ZIP_BASE}/us/${query}`).catch(() => { throw new WeatherError("That ZIP code was not found."); });
    const p = data.places?.[0];
    if (!p) throw new WeatherError("That ZIP code was not found.");
    return { name: `${p["place name"]}, ${p["state abbreviation"]} ${query}`, latitude: Number(p.latitude), longitude: Number(p.longitude) };
  }
  const [cityPart, statePart] = query.split(",").map(s => s.trim());
  const stateName = statePart ? (STATES[statePart.toUpperCase()] || statePart) : null;
  const data = await getJson(`${GEO_BASE}/v1/search?name=${encodeURIComponent(cityPart)}&count=20&language=en&format=json`);
  let results = (data.results || []).filter(r => r.country_code === "US");
  if (stateName) {
    const narrowed = results.filter(r => (r.admin1 || "").toLowerCase() === stateName.toLowerCase());
    if (narrowed.length) results = narrowed;
  }
  const hit = results[0];
  if (!hit) throw new WeatherError("Could not find that US location. Try 'City, ST' or a 5-digit ZIP code.");
  return { name: `${hit.name}, ${hit.admin1 || "US"}`, latitude: hit.latitude, longitude: hit.longitude };
}

async function fetchDailyTemps(latitude, longitude, start, end) {
  const url = `${ARCHIVE_BASE}/v1/archive?latitude=${latitude}&longitude=${longitude}&start_date=${start}&end_date=${end}&daily=temperature_2m_mean&temperature_unit=fahrenheit&timezone=auto`;
  const data = await getJson(url);
  const times = data.daily?.time, temps = data.daily?.temperature_2m_mean;
  if (!Array.isArray(times) || !Array.isArray(temps)) throw new WeatherError("The weather service returned no daily temperatures for those dates.");
  const daily = {};
  times.forEach((t, i) => { if (Number.isFinite(temps[i])) daily[t] = temps[i]; });
  return daily;
}

function dateRange(bills) {
  const starts = bills.map(b => b.period_start).sort(), ends = bills.map(b => b.period_end).sort();
  const today = new Date().toISOString().slice(0, 10);
  const end = ends[ends.length - 1] > today ? today : ends[ends.length - 1];
  return { start: starts[0], end };
}

function eachDay(start, end) {
  const out = [];
  for (let t = new Date(`${start}T00:00:00Z`).getTime(), e = new Date(`${end}T00:00:00Z`).getTime(); t <= e; t += 86400000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

// Fill each bill's heating/cooling degree days and average temperature from daily temperatures.
// Values already present in the CSV are kept. Periods with under 90% weather coverage are left empty.
function applyWeather(bills, weather) {
  if (!weather?.daily) return bills;
  return bills.map(b => {
    if (Number.isFinite(b.cooling_degree_days) && Number.isFinite(b.heating_degree_days)) return b;
    const days = eachDay(b.period_start, b.period_end);
    const temps = days.map(d => weather.daily[d]).filter(Number.isFinite);
    if (temps.length < days.length * 0.9) return b;
    const scale = days.length / temps.length;
    return {
      ...b,
      average_temperature_f: Number((temps.reduce((s, t) => s + t, 0) / temps.length).toFixed(1)),
      cooling_degree_days: Number((temps.reduce((s, t) => s + Math.max(0, t - BALANCE_F), 0) * scale).toFixed(1)),
      heating_degree_days: Number((temps.reduce((s, t) => s + Math.max(0, BALANCE_F - t), 0) * scale).toFixed(1))
    };
  });
}

module.exports = { resolveLocation, fetchDailyTemps, dateRange, applyWeather, WeatherError, BALANCE_F };
