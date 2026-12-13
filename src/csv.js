function splitCsvLine(line) {
  const fields = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];

    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === "," && !inQuotes) {
      fields.push(field.trim());
      field = "";
    } else {
      field += char;
    }
  }

  fields.push(field.trim());
  return fields;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];

    if (char === '"') {
      if (inQuotes && text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === "," && !inQuotes) {
      row.push(field.trim());
      field = "";
    } else if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(field.trim());
      if (row.some(value => value !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }

  row.push(field.trim());
  if (row.some(value => value !== "")) rows.push(row);
  if (inQuotes) throw new Error("CSV has an unmatched quotation mark.");
  return rows;
}

function normalizeHeader(header) {
  return String(header)
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function getNumber(row, headers, candidates, required = false) {
  const key = candidates.find(candidate => headers.includes(candidate));
  if (!key) {
    if (required) throw new Error(`Missing required CSV column. Expected one of: ${candidates.join(", ")}`);
    return null;
  }

  const raw = row[headers.indexOf(key)];
  if (raw === undefined || raw === "") {
    if (required) throw new Error(`A required value is blank in column "${key}".`);
    return null;
  }

  const value = Number(String(raw).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(value)) throw new Error(`Invalid number "${raw}" in column "${key}".`);
  return value;
}

function getText(row, headers, candidates) {
  const key = candidates.find(candidate => headers.includes(candidate));
  return key ? (row[headers.indexOf(key)] || "").trim() : "";
}

function validateDate(value, label, rowNumber) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`Row ${rowNumber}: ${label} must use YYYY-MM-DD format. Received "${value}".`);
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error(`Row ${rowNumber}: "${value}" is not a real calendar date.`);
  }
  return value;
}

function parseBillsCsv(csvText) {
  const rows = parseCsv(csvText);
  if (rows.length < 2) throw new Error("CSV must include a header row and at least one data row.");

  const headers = rows[0].map(normalizeHeader);
  const output = [];

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const rowNumber = i + 1;

    const start = getText(row, headers, ["period_start"]);
    const end = getText(row, headers, ["period_end"]);
    const periodStart = validateDate(start, "period_start", rowNumber);
    const periodEnd = validateDate(end, "period_end", rowNumber);

    const days = getNumber(row, headers, ["billing_days", "period_days"], true);
    const kwh = getNumber(row, headers, ["electricity_kwh", "total_electric_usage_kwh", "total_electric_usage"], true);
    const charges = getNumber(row, headers, ["current_charges", "current_charge"], true);

    if (days <= 0 || days > 100) throw new Error(`Row ${rowNumber}: billing_days must be between 1 and 100.`);
    if (kwh < 0) throw new Error(`Row ${rowNumber}: electricity_kwh cannot be negative.`);
    if (charges < 0) throw new Error(`Row ${rowNumber}: current_charges cannot be negative.`);
    if (periodEnd < periodStart) throw new Error(`Row ${rowNumber}: period_end is before period_start.`);

    output.push({
      due_date: getText(row, headers, ["due_date"]) || null,
      period_start: periodStart,
      period_end: periodEnd,
      billing_days: days,
      current_charges: charges,
      electricity_kwh: kwh,
      gas_usage_ccf: getNumber(row, headers, ["gas_usage_ccf", "total_gas_usage_ccf"], false),
      average_temperature_f: getNumber(row, headers, ["average_temperature_f"], false),
      heating_degree_days: getNumber(row, headers, ["heating_degree_days"], false),
      cooling_degree_days: getNumber(row, headers, ["cooling_degree_days"], false)
    });
  }

  return output;
}

module.exports = { parseBillsCsv };
