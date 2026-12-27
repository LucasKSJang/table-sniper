// A price as a site writes it (a number, "$1,234.50", or DoorDash's object of cents), in dollars. null when there is none to read: such
// a table may be free or cost more than any cap, so the bot asks before it books it (autoAllowed in src/rules.mjs).
export function money(m) {
  if (typeof m === 'number') return Number.isFinite(m) ? m : null;
  if (typeof m === 'string') {
    const digits = m.replace(/[^0-9.]/g, '');
    return /\d/.test(digits) ? money(Number(digits)) : null;
  }
  if (typeof m?.unit_amount === 'number') return m.unit_amount / 10 ** (m.decimal_places ?? 2);
  if (typeof m?.display_string === 'string') return money(m.display_string);
  return null;
}
