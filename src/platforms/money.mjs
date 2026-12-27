// A price as a site writes it (a number, "$1,234.50", or DoorDash's object of cents), in dollars. null when there is none to read, or one
// written in any other way: such a table may be free or cost more than any cap, so the bot asks before it books it (autoAllowed in
// src/rules.mjs).
export function money(m) {
  if (typeof m === 'number') return Number.isFinite(m) && m >= 0 ? m : null;
  if (typeof m === 'string') return /^\$?(\d+|\d{1,3}(,\d{3})+)(\.\d{1,2})?$/.test(m.trim()) ? Number(m.replace(/[$,]/g, '')) : null;
  if (typeof m?.unit_amount === 'number') return money(m.unit_amount / 10 ** (m.decimal_places ?? 2));
  if (typeof m?.display_string === 'string') return money(m.display_string);
  return null;
}
// What the site sent in place of a price that could not be read, for the log: the total, and which other fields came with it.
export const priceSeen = block => JSON.stringify({ total: block?.total ?? null, fields: Object.keys(block ?? {}) }).slice(0, 300);
