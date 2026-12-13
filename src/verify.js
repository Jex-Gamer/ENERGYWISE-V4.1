// Automatic fact-check of AI answers: every number the AI writes is compared with the numbers that
// exist in the household's data or in results returned by the calculator tools. This catches
// invented figures; it cannot judge whether an explanation is correct.

const NUM = /\$?-?\d[\d,]*(?:\.\d+)?%?/g;

function collect(value, out) {
  if (typeof value === "number") { if (Number.isFinite(value)) out.push(value); }
  else if (typeof value === "string") { for (const m of value.matchAll(NUM)) out.push(parse(m[0]).value); }
  else if (Array.isArray(value)) value.forEach(v => collect(v, out));
  else if (value && typeof value === "object") Object.values(value).forEach(v => collect(v, out));
}

function parse(token) {
  const clean = token.replace(/[$,%]/g, "");
  const dot = clean.indexOf(".");
  return { value: Number(clean), decimals: dot < 0 ? 0 : clean.length - dot - 1, hasUnit: /[$%]/.test(token) };
}

function claimsIn(text) {
  const cleaned = String(text)
    .replace(/\d{4}-\d{2}-\d{2}/g, " ")
    .replace(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:,?\s*\d{4})?/gi, " ")
    .replace(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}/gi, " ")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "")
    .replace(/gemini[-\w.]*/gi, " ");
  const out = [];
  for (const m of cleaned.matchAll(NUM)) {
    const p = parse(m[0]);
    if (!Number.isFinite(p.value)) continue;
    if (!p.hasUnit && Number.isInteger(p.value) && Math.abs(p.value) <= 12) continue;
    if (!p.hasUnit && Number.isInteger(p.value) && p.value >= 2000 && p.value <= 2100 && !m[0].includes(",")) continue;
    out.push({ text: m[0], ...p });
  }
  return out;
}

function matches(claim, known) {
  const tol = 0.5 * 10 ** -claim.decimals + 1e-9;
  const x = Math.abs(claim.value);
  return known.some(y0 => {
    const y = Math.abs(y0);
    if (Math.abs(x - y) <= tol) return true;
    if (Math.abs(x - y * 100) <= tol) return true;
    if (y >= 10 && Math.abs(x - y) / y <= 0.015) return true;
    return false;
  });
}

function verifyReply(text, sources) {
  const known = [];
  sources.forEach(s => collect(s, known));
  const claims = claimsIn(text);
  const unverified = [];
  let matched = 0;
  for (const c of claims) { if (matches(c, known)) matched++; else if (!unverified.includes(c.text)) unverified.push(c.text); }
  return { checked: claims.length, matched, unverified: unverified.slice(0, 8) };
}

module.exports = { verifyReply };
