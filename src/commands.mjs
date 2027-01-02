import { pauseButtons, datePickerButtons, timePickerButtons, restaurantPickerButtons, decideReply, handoffReply, mineReply, watchAgainReply, statusText, fmtDate, msg } from './messages.mjs';
import { zonedParts, isDate, isTime } from './time.mjs';
import { newId, updateRestaurant } from './rules.mjs';
import { pauseFor, resumeAll, pauseText, resumeText } from './pauses.mjs';
import { ruleWaits } from './dashboard/board.mjs';

// What the menu sends, in any letter case: Telegram's keyboard and Discord's slash commands (messages.mjs MENU).
const WORDS = {
  '/start': 'menu', menu: 'menu',
  status: 'status',
  pause: 'pause',
  resume: 'resume',
  'add auto-book': 'auto',
};

// What [I booked it] under a link and [Watch again] carry (bookedButtons and watchAgainButtons in messages.mjs).
const MINE = /^([a-z0-9-]+):(\d{4}-\d{2}-\d{2}):(\*|\d{2}:\d{2}):(\*|[1-8])$/;
const AGAIN = /^([a-z0-9-]+):(\d{4}-\d{2}-\d{2}T[\d:.]+Z)$/;

export function createCommands({ store, fleet, now = () => new Date() }) {
  const zonedNow = () => {
    const p = zonedParts(now());
    return { ...p, stamp: `${p.dateStr}T${p.timeStr}` };
  };
  const restaurant = id => store.readRules().restaurants.find(x => x.id === id) ?? null;

  // Pauses are shared: they stop every restaurant.
  function addPause(kind, source) {
    const pause = pauseFor(kind, now(), source);
    if (!pause) return 'Unknown choice.';
    const r = store.readRules();
    r.pauses.push(pause);
    const v = store.writeRules(r, source);
    if (!v.ok) return `Could not save: ${v.errors.join(', ')}`;
    return pauseText(pause);
  }

  function resume(source) {
    const { rules, resumed } = resumeAll(store.readRules(), now());
    if (resumed) store.writeRules(rules, source);
    return resumeText(resumed);
  }

  function addAuto(rid, date, range, source) {
    const x = restaurant(rid);
    if (!x || !isDate(date) || !['all', 'eve'].includes(range)) return 'Unknown choice.';
    const eve = range === 'eve';
    const rule = { id: newId('r'), type: 'auto', dateFrom: date, dateTo: date,
      timeFrom: eve ? '18:00' : null, timeTo: eve ? '21:00' : null, maxChargeUsd: null, note: source };
    const v = store.writeRules(updateRestaurant(store.readRules(), rid, y => ({ ...y, rules: [...y.rules, rule] })), source);
    if (!v.ok) return `Could not save: ${v.errors.join(', ')}`;
    const when = `${x.name}, ${fmtDate(date)}, ${eve ? '6–9 PM' : 'all day'}`;
    const waits = ruleWaits(x, ' on the dashboard');
    return waits ? `✅ The rule is saved for ${when}. ${waits}` : `✅ Auto-book is on for ${when}. In that window the bot books and pays without asking, whatever the table costs.`;
  }

  // It warns only where the bot then books by itself.
  const askDate = x => ({ message: { text: `${x.name}: which date should be auto-booked?${ruleWaits(x) ? '' : ' (The bot books and pays without asking, whatever the table costs. To set a limit, add the rule on the dashboard.)'}`,
    buttons: datePickerButtons(zonedNow().dateStr, x.daysAhead, x.id) } });

  return async function onUpdate(u) {
    const source = u.channel === 'discord' ? 'discord' : 'telegram';
    if (u.type === 'message') {
      // The link that the setup shows sends a code after /start, and the bot reads that message once it runs.
      switch (WORDS[String(u.text ?? '').toLowerCase().replace(/^\/start .*$/, '/start')]) {
        case 'menu':
          return { message: { text: 'table-sniper menu.', menu: true } };
        case 'status': {
          // 2026-12-05: only the restaurants switched on; the others are counted in one line.
          const all = fleet.status();
          const on = all.filter(s => s.enabled !== false);
          const parts = on.length ? on.map(statusText) : ['No restaurant is switched on.'];
          if (all.length > on.length) parts.push(msg.offCount(all.length - on.length));
          return { message: { text: parts.join('\n\n'), menu: true } };
        }
        case 'pause':
          return { message: { text: 'Pause for how long? (all restaurants)', buttons: pauseButtons() } };
        case 'resume':
          return { message: { text: resume(source), menu: true } };
        case 'auto': {
          const all = store.readRules().restaurants;
          if (!all.length) return { message: { text: 'There is no restaurant on the list yet. Add one from the dashboard.', menu: true } };
          const list = all.filter(x => x.enabled !== false);
          if (!list.length) return { message: { text: 'No restaurant is switched on. Turn one on from the dashboard first.', menu: true } };
          return list.length === 1 ? askDate(list[0]) : { message: { text: 'Which restaurant?', buttons: restaurantPickerButtons(list) } };
        }
        default:
          return { message: { text: 'Please use the menu buttons below.', menu: true } };
      }
    }
    const parts = u.data.split(':');
    const kind = parts[0];
    const id = u.data.slice(kind.length + 1);
    if (kind === 'ok' || kind === 'no' || kind === 'me') {
      const decision = { ok: 'confirm', no: 'cancel', me: 'manual' }[kind];
      const result = fleet.decide(id, decision);
      return { toast: decideReply(decision, result) };
    }
    if (kind === 'did' || kind === 'didnt') {
      const result = await fleet.handoff(id, kind === 'did');
      // An unknown [I booked it] locked nothing, so handoffReply says so plainly.
      return { toast: handoffReply(kind === 'did', result) };
    }
    if (kind === 'mine') {
      const [, rid, date, time, size] = MINE.exec(id) ?? [];
      if (!isDate(date) || (time !== '*' && !isTime(time))) return null;
      const slot = { date, time: time === '*' ? null : time, partySize: size === '*' ? null : Number(size) };
      return { toast: mineReply(await fleet.bookedByHand(rid, slot)) };
    }
    if (kind === 'again') {
      const [, rid, at] = AGAIN.exec(id) ?? [];
      return rid ? { toast: watchAgainReply(await fleet.watchAgain(rid, at)) } : null;
    }
    if (kind === 'pause') return { message: { text: addPause(parts[1], source), menu: true } };
    if (kind === 'auto') {
      // Buttons from when the bot knew only one restaurant carry no restaurant id; they meant that one, the first.
      const legacy = isDate(parts[2]);
      const [step, rid, date, range] = legacy
        ? [parts[1], store.readRules().restaurants[0]?.id, parts[2], parts[3]]
        : [parts[1], parts[2], parts[3], parts[4]];
      const x = restaurant(rid);
      if (!x) return { message: { text: 'Unknown restaurant.', menu: true } };
      if (step === 'r') return askDate(x);
      if (step === 'd' && isDate(date)) return ({ message: { text: `${x.name}, ${fmtDate(date)}: which time of day?`, buttons: timePickerButtons(date, x.id) } });
      if (step === 't') return { message: { text: addAuto(x.id, date, range, source), menu: true } };
    }
    return null;
  };
}
