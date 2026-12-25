// Resy booking-window rehearsal. Attaches to the user's bot Chrome on 127.0.0.1:<TS_CDP_PORT>
// and uses only what it opens itself: one tab in the logged-in window and one fresh anonymous context.
// It opens one booking window, reads the charge and the policy, looks for "Reserve Now" without
// pressing it, and closes the window. The adapter's booking method is taken out before anything runs,
// so this script cannot book. It never closes the user's Chrome.
//   node scripts/resy-rehearse.mjs <slug> <venueId> <YYYY-MM-DD> <party> [HH:MM]
import { chromium } from 'playwright-core';
import { cdpPort, loadSettings } from '../src/env.mjs';
import { createResyAdapter } from '../src/platforms/resy.mjs';

const [slug, venueIdArg, date, partyArg, time = null] = process.argv.slice(2);
const venueId = Number(venueIdArg);
const partySize = Number(partyArg);
if (!slug || !Number.isInteger(venueId) || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || !Number.isInteger(partySize)) {
  console.error('usage: node scripts/resy-rehearse.mjs <slug> <venueId> <YYYY-MM-DD> <party> [HH:MM]');
  process.exit(2);
}

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort(loadSettings())}`);
const page = await browser.contexts()[0].newPage();
const anon = await browser.newContext();
const watchPage = await anon.newPage();
const target = { platform: 'resy', name: slug, venueId, slug, location: 'new-york-ny' };
const { confirm: _never, ...safe } = createResyAdapter({ page, watchPage, getTarget: () => target, log: e => console.error('log', JSON.stringify(e)) });

const out = { venue: slug, date, partySize };
try {
  const listed = await safe.listSlots({ dates: [date], partySize });
  out.listed = { status: listed.status, times: listed.slots.map(s => `${s.time} ${s.seatingType}`), openDays: listed.openDays ?? [] };
  const slot = listed.slots.find(s => !time || s.time === time) ?? null;
  if (!slot) {
    out.error = 'no slot to open';
  } else {
    out.slot = { date: slot.date, time: slot.time, seatingType: slot.seatingType, captcha: slot.captcha };
    const h = await safe.hold(slot);
    out.hold = { ok: h.ok, reason: h.reason ?? null, detail: h.detail ?? null, expiresAt: h.hold?.expiresAt?.toISOString() ?? null };
    if (h.ok) {
      const co = await safe.checkout(h.hold);
      out.checkout = { chargeNowUsd: co.chargeNowUsd, requireCard: co.requireCard, seating: co.seating, policy: co.policyText.slice(0, 160) };
      out.button = await safe.findConfirm();
      await safe.release(h.hold);
      out.released = true;
    }
  }
} catch (err) {
  out.error = String(err?.message ?? err);
} finally {
  console.log(JSON.stringify(out, null, 2));
  await page.close().catch(() => {}); // closing its own tab also closes a booking window left open
  await anon.close().catch(() => {});
}
process.exit(0);
