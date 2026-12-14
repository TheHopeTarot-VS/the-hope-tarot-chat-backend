// lib/reportFacts.js
//
// FACTS the report writer is allowed to state. The language model cannot work
// out planet positions, so it is never asked to. Only these are given to it:
//   * numbers that can be computed exactly (life path, name number, age),
//   * the year being forecast,
//   * optional chart data from your own calculator API (REPORT_CHART_API_URL),
//   * optional owner-supplied transit notes (REPORT_TRANSIT_NOTES), written and
//     checked by the astrologer, e.g. "Saturn is in Pisces until early 2028".
// If a fact is not here, the writer is told to speak in general terms.

const PYTHAGOREAN = {
  a: 1, j: 1, s: 1, b: 2, k: 2, t: 2, c: 3, l: 3, u: 3, d: 4, m: 4, v: 4,
  e: 5, n: 5, w: 5, f: 6, o: 6, x: 6, g: 7, p: 7, y: 7, h: 8, q: 8, z: 8, i: 9, r: 9,
};

function reduce(n) {
  let v = Math.abs(Math.trunc(n));
  while (v > 9 && v !== 11 && v !== 22 && v !== 33) {
    v = String(v).split('').reduce((a, d) => a + Number(d), 0);
  }
  return v;
}

/** Life path number from YYYY-MM-DD. Master numbers 11, 22, 33 are kept. */
export function lifePathNumber(dob) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dob || ''));
  if (!m) return null;
  const parts = [m[1], m[2], m[3]].map((p) => reduce(Number(p)));
  return reduce(parts.reduce((a, b) => a + b, 0));
}

/** Pythagorean name number. Only A-Z letters count; Devanagari names return null. */
export function nameNumber(name) {
  const letters = String(name || '').toLowerCase().replace(/[^a-z]/g, '');
  if (!letters) return null;
  return reduce(letters.split('').reduce((a, ch) => a + (PYTHAGOREAN[ch] || 0), 0));
}

export function ageOn(dob, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dob || ''));
  if (!m) return null;
  let age = now.getUTCFullYear() - Number(m[1]);
  const before = now.getUTCMonth() + 1 < Number(m[2])
    || (now.getUTCMonth() + 1 === Number(m[2]) && now.getUTCDate() < Number(m[3]));
  if (before) age -= 1;
  return age >= 0 && age < 120 ? age : null;
}

async function fetchChart(order, inputs) {
  const url = process.env.REPORT_CHART_API_URL;
  if (!url) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        report_type: order.report_type,
        name: inputs.name, dob: inputs.dob, tob: inputs.tob || '', place: inputs.place || '',
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const text = (await res.text()).slice(0, 6000);
    return text || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Builds the facts block placed in every section prompt. */
export async function buildFacts(order, now = new Date()) {
  const inputs = order.inputs || {};
  const lines = [];
  const first = order.report_type === 'couple' ? inputs.a_name : (inputs.name || order.full_name);
  if (first) lines.push(`Name: ${first}`);
  if (order.report_type === 'couple') {
    lines.push(`Partner name: ${inputs.b_name || ''}`);
    const a = lifePathNumber(inputs.a_dob); const b = lifePathNumber(inputs.b_dob);
    if (a) lines.push(`Life path number (you): ${a}`);
    if (b) lines.push(`Life path number (partner): ${b}`);
  } else {
    const lp = lifePathNumber(order.dob || inputs.dob);
    if (lp) lines.push(`Life path number: ${lp}`);
    const nn = nameNumber(first);
    if (nn) lines.push(`Name number (current spelling): ${nn}`);
    const age = ageOn(order.dob || inputs.dob, now);
    if (age != null) lines.push(`Age today: ${age}`);
    if (inputs.tob) lines.push('Birth time was given.'); else lines.push('Birth time was NOT given: do not claim anything that needs it.');
    if (inputs.place) lines.push(`Birth place: ${inputs.place}`);
  }
  if (inputs.gender) lines.push(`Gender: ${inputs.gender}`);
  if (inputs.target_year) lines.push(`Forecast year: ${inputs.target_year}`);
  if (order.report_type === 'yearly-2027') lines.push('Forecast year: 2027');
  if (inputs.current_role) lines.push(`Current role or industry: ${inputs.current_role}`);
  if (inputs.planning_horizon) lines.push(`Planning horizon: next ${inputs.planning_horizon} months`);
  if (inputs.use_case) lines.push(`Main use of the name: ${inputs.use_case}`);
  if (inputs.professional_spelling) lines.push(`Professional spelling: ${inputs.professional_spelling}`);
  if (inputs.gender_pref) lines.push(`Name for: ${inputs.gender_pref}; style: ${inputs.style || 'any'}; surname: ${inputs.surname || 'none'}; avoid: ${inputs.avoid || 'none'}`);

  const chart = await fetchChart(order, inputs);
  if (chart) lines.push(`Chart data from the calculator (use only what is stated here):\n${chart}`);
  const notes = String(process.env.REPORT_TRANSIT_NOTES || '').trim();
  if (notes) lines.push(`Transit notes from the astrologer (use only these for planet positions):\n${notes.slice(0, 3000)}`);
  return lines.join('\n');
}
