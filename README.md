# ENERGYWISE v3 — Public Team Demo

ENERGYWISE is a Node.js web application with three tabs:

1. **Energy Usage & Statistics** — charts, descriptive statistics, correlations, regression, anomaly screening, and an exploratory estimate.
2. **AI Hidden Waste Analyzer** — evidence-linked pattern detection, possible explanations, recommended investigations, and carefully qualified potential cost impact, plus an optional **Gemini AI report and chatbot**.
3. **Appliance Results** — imports an appliance list, compares it with your real bills (share of household use explained, cost per appliance, ratings that look off, missing big loads), with its own Gemini report and chatbot.

## Public website deployment (share with teammates)

This project is ready to deploy as a Node web service on Render.

1. Create a GitHub repository and upload the contents of this `ENERGYWISE` folder to its root. Do not upload real utility bills or personal information.
2. Sign in to Render and choose **New → Blueprint** (or **New → Web Service**).
3. Connect the GitHub repository. If using Blueprint, Render reads `render.yaml` automatically. If creating a Web Service manually, select **Node**, set build command to `npm install`, and start command to `npm start`.
4. Deploy. Render will provide a public HTTPS URL such as `https://your-service-name.onrender.com`.
5. Open that URL and share it with teammates. They can load the synthetic demo dataset or import their own CSV.

The free Render service may sleep when idle and take a little time to wake up. A public URL is created only after you deploy it from your own hosting account; this ZIP does not itself publish a live website.

## What's new in v3.1
- **Hidden-waste cards.** Tabs 2 and 3 now show cards instead of dashboards. Each card has the usage pattern, the context behind it, and personalized steps with dollar figures. An optional "About your home" form (cooling, heating, weekday occupancy, EV, people) tailors the advice. Cards are computed from your own data (`src/cards.js`); Gemini summarizes and answers questions on top.

## What's new in v3
- **Cost first.** The Overview opens with total cost, average bill, next-bill estimate and change vs. a year ago, then a large "Cost per billing period" chart. Red bars are unusual use, amber bars have an odd price per kWh, and the dashed line is the typical cost for that period.
- **"Is any billing period unusual?"** now sits on the Overview. Enter a city or ZIP to get the weather-normalized "what a typical period should look like" chart (shaded normal range) and a within-the-screen-or-unusual chart.
- **Linear trend and kWh charts are small**; mean/STDEV and the all-periods table stay in the collapsed technical section.
- **Hidden Waste tab** starts with a statistical waste scan (extra use in dollars, always-on cost, heating/cooling cost, odd prices), then a short AI verdict (headline, what happened, 3 things to check, ways to save). Savings numbers are computed in code and fact-checked. Chat is a collapsed follow-up.
- **Findings are one-line collapsible rows**, with minor notes tucked away.

## What's new in 2.4

- **Weather-aware waste detection.** Enter a city or ZIP on tab 2 and each bill is compared with the weather for its billing dates (free Open-Meteo data, no key). A fitted model gives "expected" use; only bills that are statistically unusual *and* at least 10% above expectation are flagged, so a hot summer is no longer mistaken for waste. Without a location the app falls back to a time-of-year model.
- **Measured accuracy.** `node validation/run_validation.js` simulates households, injects known +20/40/60% extra use, and compares the original whole-history screen, a seasonal model and the weather model (precision, recall, false alarms). Results are written to `public/validation_results.json` and shown on tab 2. Add `--gemini 20` with your key to include Gemini reading raw bills.
- **Smarter AI.** Gemini now gets the weather-adjusted results, can call calculator tools (savings what-ifs, bill lookups, exact arithmetic), streams its answer, and every figure it writes is checked against your data (green or amber fact-check badge). Busy responses are retried automatically.
- **Plain-language tab 1.** Usage, cost, trend rate, next-bill estimate and year-over-year come first; mean, standard deviation and outlier tables are in a collapsed "Technical statistics" section.
- **Appliance tab.** New CSV columns `kwh_per_year` and `weekly_usage`; checks implied watts against typical power for each appliance type.

## AI feedback with Google AI Studio (Gemini)

The AI report and chat panels (tabs 2 and 3) call the Gemini API from the **server**, so the key is never sent to browsers.

1. Create a free key at <https://aistudio.google.com/apikey>.
2. Locally: copy `.env.example` to `.env` and set `GEMINI_API_KEY`. On Render: add `GEMINI_API_KEY` under Environment (the blueprint declares it with `sync: false`).
3. Optional: set `GEMINI_MODEL` (optional; by default the server tries current Gemini Flash models and uses the first one your key can access) if you want a different Gemini model.

Without a key the app still works; the AI panels show a setup notice.

What is sent to Google when someone clicks an AI button: a summary of that browser's bill periods (dates, kWh, charges), computed statistics, local findings, and the appliance list (names, quantities, ratings). Not account numbers, names or addresses, but do not put those in appliance names either. Free-tier Gemini API content may be used by Google to improve its products, so review Google's current terms before using real household data, and use a paid-tier key if that matters to you.

Protection for your quota: AI requests are rate limited per browser workspace, per IP, and per day (`AI_LIMIT_PER_WORKSPACE`, `AI_LIMIT_PER_IP`, `AI_DAILY_LIMIT`).

## Appliance CSV format

```
Appliance,Quantity,kwh_per_year,weekly_usage
Refrigerator,1,653kWh,168 hr
Television,1,395kWh,4 hr
```

`kwh_per_year` is kWh per year per unit (the `kWh` suffix is fine); `weekly_usage` is hours of use per week per unit. An optional `Data Type` column (Estimated or Manufacturer) lowers confidence for estimated rows. The older `Rated_kWh` header still works. "Typical range" checks use rough built-in planning ranges, not official standards. The household breakdown estimates baseload from your lowest-use billing periods and is a screening estimate only.

Ready-made files are in `public/sample_data/` (the project's own data) and `public/demo_appliances.csv` (synthetic).

## Team access and privacy model

- Each browser gets a separate random workspace ID.
- Imported CSV text is saved in that browser's local storage so it can be restored after a page refresh or server restart.
- The server keeps the active analysis records in memory only; it does not write user bills to a shared JSON file or database.
- Teammates who open the same public URL do **not** see one another's imported bills. They can independently load the synthetic demo data or import their own data.
- The CSV is sent to the ENERGYWISE server for analysis while the page is in use. Use the HTTPS Render URL, and do not upload account numbers, names, street addresses, or other sensitive information.
- This is a prototype workspace separation mechanism, not account-based authentication. It is suitable for a team demonstration with non-sensitive or synthetic data, not for storing confidential customer records.
- Clearing browser site data removes that browser's saved CSV. Server restarts clear in-memory workspaces, but the browser can restore its own last imported CSV when it reconnects.

## Run locally

Requirements: Node.js LTS (Node 22+ recommended).

```bash
npm install
npm start
```

Open `http://localhost:3000`. Keep the terminal open while using the app; stop it with `Ctrl+C`.

## Try the demo

Click **Load demo data**. The included 12-month dataset is synthetic and clearly intended for demonstrating charts and analysis. It is not real household usage data and must not be used as research evidence.

## Import your own CSV

Use one row per billing period and these required column names:

```csv
period_start,period_end,billing_days,current_charges,electricity_kwh
```

Optional columns: `due_date`, `gas_usage_ccf`, `average_temperature_f`, `heating_degree_days`, `cooling_degree_days`.

- Dates must be actual dates formatted `YYYY-MM-DD`, with the correct year.
- `billing_days` must be positive.
- `current_charges` means the current bill's charges, not a previous balance plus current amount due.
- `electricity_kwh` is total electric use for that billing period.
- Use numeric values without units.
- Do not include account numbers, names, addresses, meter numbers, or other personal information.

## How the Hidden Waste Analyzer works

The findings cards use an **explainable local inference engine**. It combines robust statistical screening, recent-period trend comparisons, cost-per-kWh comparisons, and energy-efficiency rules, and runs entirely on your server with no API key. The rules are transparent so a student can explain why each finding appeared. The separate Gemini panels are optional and add natural-language explanation and chat on top of those numbers.

- **Unusually high consumption:** finds billing periods above the upper IQR screening boundary using kWh/day, so different bill lengths are comparable. It estimates usage above the household median daily-use baseline.
- **Recent upward shift:** compares the latest three billing periods with the three immediately before them when enough records exist.
- **Electricity cost intensity:** checks whether charges per kWh have increased. This can indicate a rate/fee change rather than energy waste.
- **Data-gap finding:** explains why monthly totals cannot identify standby loads or individual appliances.

Potential cost impact is an illustrative comparison, not guaranteed savings. Monthly bill totals cannot reveal hourly baseload, overnight patterns, appliance-level consumption, or the cause of an increase. A finding does not identify an appliance or establish causation.

## Research next step

Create a separate synthetic test copy of the real dataset, inject known +20%, +40%, and +60% usage increases into selected billing periods, and measure detection precision, recall, and false-positive rate. Keep synthetic rows separate from real bills and label them clearly. Additional weather data, hourly usage, and appliance measurements would make the investigation stronger.

## Troubleshooting

- `node is not recognized`: close and reopen Command Prompt after installing Node.js; verify Add to PATH was selected.
- Port 3000 is in use: set `PORT=3001` before `npm start`, then open `http://localhost:3001`.
- Blank charts: check internet access for the Chart.js CDN.
- Date import errors: use actual `YYYY-MM-DD` dates with correct years.
