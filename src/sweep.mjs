import { isDate, addDays } from './time.mjs';

// The order in which the slow checks look at a restaurant's dates on a platform that is asked for one date at a time (DoorDash).
// Every table that people were seen to give up there was for the same day or the next one (November and December 2026), while a pass
// over all the dates took up to 26 minutes. So today and tomorrow, if the person wants those days, come back as often as the
// restaurant is set to be checked, at most every other check, and the later dates take turns in between, a few at a time. After the
// last of them the pass rests for as long as that setting says. With several restaurants on, every check waits for its turns and takes
// longer than a short setting: then the two take turns.
// saved: where the last run left the pass, see position().
export function createSweep(saved) {
  let next = positionIn(saved); // the later date that comes next, null while no pass is under way
  let nearRest = null; // { from, until } (ms): today and tomorrow are not due again before
  let passRest = null; // the same for the next pass
  let nearLast = false; // no later dates have been given out since today and tomorrow were read
  let given = null; // what next() gave last: whether those are today and tomorrow, when, and which date comes after them
  let has = {}; // whether there are days of either kind
  // How long a rest still lasts. One from before the clock was set back is over.
  const left = (rest, at) => (rest && at >= rest.from ? Math.max(0, rest.until - at) : 0);
  return {
    // The dates that the next check reads. dates: today up to the last one. perCheck: how many a check reads. wants(date): whether
    // the person wants a table on that day at all. at: the time now (ms). They stay due until read() is called, which a check that
    // threw or was cut short does not do; after one that was refused they wait for their next turn. A check that comes before
    // anything is due reads today and tomorrow.
    next(dates, { perCheck, wants, at }) {
      const near = dates.slice(0, perCheck).filter(wants);
      const later = dates.filter(d => !near.includes(d));
      has = { near: near.length > 0, later: later.length > 0 };
      const passIsOn = has.later && (next !== null || !left(passRest, at));
      if (has.near && (!passIsOn || (!nearLast && !left(nearRest, at)))) {
        given = { near: true, at };
        return near;
      }
      const from = Math.max(0, later.findIndex(d => next !== null && d >= next));
      given = { near: false, then: later[from + perCheck] ?? null };
      nearLast = false;
      return later.slice(from, from + perCheck);
    },
    // The check of those dates is over. everyMs: the restaurant's interval. Today and tomorrow rest from when their check began.
    read({ at, everyMs }) {
      if (given.near) {
        nearLast = true;
        nearRest = { from: given.at, until: given.at + everyMs };
        return;
      }
      next = given.then;
      if (next === null) passRest = { from: at, until: at + everyMs };
    },
    // How long until the next check is due (ms).
    dueIn: at => (next !== null ? 0 : Math.min(has.near ? left(nearRest, at) : Infinity, has.later ? left(passRest, at) : Infinity)),
    // What a start needs to go on with the pass, so that the last dates get their turn however often the bot starts. A date, so that
    // midnight does not start the pass over either.
    position: () => ({ next }),
    // Today and tomorrow are due at once, and no pass rests.
    restart() {
      nearRest = null;
      passRest = null;
      nearLast = false;
    },
  };
}

// Until 2026-12 the position was the first date and how many of the dates had been read.
function positionIn(saved) {
  if (isDate(saved?.next)) return saved.next;
  return isDate(saved?.day) && Number.isInteger(saved.next) && saved.next > 0 ? addDays(saved.day, saved.next) : null;
}
