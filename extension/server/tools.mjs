// The tools the extension gives Claude, over the bot's dashboard API (api.mjs). Each answers with text for Claude, or
// throws the bot's words. A switch and the wanted times change the rules the way the dashboard page does: read with their
// revision, change, then write with it. They wait their turn, so several that Claude calls at once never refuse each other.
// An add, a removal, a pause and a resume go to routes of the bot's own and wait for nothing, so one of them can change the
// rules between another call's read and its write, as the page and a chat app can. A write refused for that is read and
// applied once more, never more. Pause and resume answer with the chat's words. Only Node built-ins: the root suite tests
// this file without the extension's packages.

const DEFAULT_ZONE = 'America/New_York';
// An add may look the restaurant up in the bot's Chrome for up to a minute; this stays under the 60 s that MCP clients
// commonly allow a call. The dashboard drops an add whose request closes before it answers.
const ADD_TIMEOUT_MS = 55_000;
const TOO_SLOW = 'The lookup took longer than Claude can wait, so nothing was added. Paste the link on the dashboard instead, or try again in a few minutes.';
// For a restaurant that the bot has no release time of, as most pasted ones and those that announce none: no tool sets one.
const NO_RELEASE = ' The bot doesn\'t know when its new tables come out. If the restaurant announces a time, ask the person to open it on the dashboard and enter that time and the number of days ahead under "When new tables come out". That can only be done there.';
const CHANGED_AGAIN = 'The rules changed again while saving, so nothing was changed. Call the tool again.';

// The list manifest.json repeats; test/extension.test.mjs checks that the two agree.
export const TOOLS = [
  {
    name: 'list_restaurants',
    description: "Lists the restaurants on the bot's list and the time zone the bot uses. For each restaurant it gives the id the other tools take, its name and platform, whether it is switched on, whether it only sends links, whether it is in test mode, its wanted days and times, whether the restaurant runs a robot check, and what the bot is doing for it now. Use this first when the person asks about their restaurants or names one to change.",
  },
  {
    name: 'switch_restaurant',
    description: 'Switches one restaurant on or off by its id. The bot watches a restaurant for tables only while it is on, and up to 5 can be on at once. Use this when the person asks to start or stop watching a restaurant.',
  },
  {
    name: 'add_restaurant',
    description: "Adds a restaurant to the bot's list from a Resy venue link or a DoorDash reservations link. The new restaurant starts switched off, sending links only and in test mode. Looking up a restaurant the bot does not know can take up to a minute. When the link's page serves more than one restaurant, the answer lists them with a store_id each; ask the person which one they mean, then call this tool again with the same link and that store_id.",
  },
  {
    name: 'set_wanted_times',
    description: "Replaces the days and times the person wants tables at one restaurant; the bot skips tables outside them. Each entry lists days (sun to sat) and a time range, from and to as HH:MM in the bot's time zone, or both null for all day. There can be at most 10 entries, and an empty list means any day at any time. Use this when the person says which days or times they want at a restaurant.",
  },
  {
    name: 'pause',
    description: "Pauses the bot for every restaurant: for one hour (1h), until 7 am in the bot's time zone (7am), or until it is resumed (inf). Use this when the person asks the bot to stop watching for a while.",
  },
  {
    name: 'resume',
    description: 'Ends the pause in effect now, so the bot watches its switched-on restaurants again. Use this when the person asks the bot to start watching again.',
  },
  {
    name: 'remove_restaurant',
    description: "Removes one restaurant from the bot's list by its id. The restaurant must be switched off first: the bot refuses to remove one that is on, and the answer says so. Removing it ends the bot's watching for it and clears what the bot keeps for it: its wanted times and rules, the table links it sent and any booking it has recorded. A reservation the person has at the restaurant stays. Use this only when the person asks to remove a restaurant from the list.",
  },
  {
    name: 'show_status',
    description: 'Shows what the bot is doing now for each restaurant it runs: its phase, its last and next checks, any table it holds or has booked, any pause, and its last error. Use this when the person asks how the bot is doing or whether it has found a table.',
  },
  {
    name: 'list_catalog',
    description: 'Lists the restaurants in the catalog the bot ships with. For each it gives the link, platform, party sizes, how many days ahead its tables open, the New York times its tables are released, whether it runs a robot check, and its id on the list when it is already listed. Use this when the person asks which restaurants they can add; to add one, pass its link to add_restaurant.',
  },
];

// The bot's own sentences when it gives them, else the status in plain words.
function botError(res) {
  const errors = Array.isArray(res.body?.errors) ? res.body.errors : [];
  return new Error(errors.length ? errors.join('\n') : `The bot answered with an error (HTTP ${res.status}). Try again in a few minutes.`);
}

function restaurantIn(rules, id) {
  const x = rules.restaurants.find(r => r.id === id);
  if (!x) throw new Error(`No restaurant on the list has the id "${id}". list_restaurants gives the ids.`);
  return x;
}

export function createTools(api) {
  // A read that must answer 200; any other answer throws the bot's words.
  async function get(apiPath, signal) {
    const res = await api.request('GET', apiPath, { signal });
    if (res.status !== 200) throw botError(res);
    return res;
  }

  // A write to one of the bot's own routes that must answer 200; any other answer throws the bot's words.
  async function post(apiPath, body, signal) {
    const res = await api.request('POST', apiPath, { body, signal });
    if (res.status !== 200) throw botError(res);
    return res;
  }

  // The changes that changeRules makes run one at a time, in the order the calls came: made at once, they would all read the
  // same revision, and all but the first write would be refused. No other call waits.
  let writes = Promise.resolve();

  // change(rules) edits the rules it is given and returns them, or returns null when nothing needs writing. A 409 means
  // they changed meanwhile, from the page, a chat app or a call that does not wait: read them again and apply the change
  // once more.
  function changeRules(change, signal) {
    const apply = async () => {
      const { body: rules, headers } = await get('/api/rules', signal);
      const next = change(rules);
      if (next === null) return { next };
      return { next, res: await api.request('PUT', '/api/rules', { body: next, headers: { 'x-rules-rev': headers['x-rules-rev'] ?? '' }, signal }) };
    };
    const turn = writes.then(async () => {
      signal?.throwIfAborted(); // cancelled while it waited: it writes nothing
      let done = await apply();
      if (done.res?.status === 409) done = await apply();
      if (done.res?.status === 409) throw new Error(CHANGED_AGAIN);
      if (done.res && done.res.status !== 200) throw botError(done.res);
      return done.next;
    });
    writes = turn.catch(() => {}); // a write that fails holds up none of the writes after it
    return turn;
  }

  return {
    async list_restaurants(args, { signal } = {}) {
      const { body: rules } = await get('/api/rules', signal);
      const { body: status } = await get('/api/status', signal);
      const phase = new Map(status.map(s => [s.id, s.phase]));
      return JSON.stringify({
        timeZone: rules.timeZone ?? DEFAULT_ZONE,
        restaurants: rules.restaurants.map(x => ({
          id: x.id, name: x.name, platform: x.platform, on: x.enabled, linkOnly: x.linkOnly === true, testMode: x.testMode,
          // In the shape set_wanted_times takes, so an entry can be passed back as it is.
          wants: x.wants.map(w => ({ days: w.days, from: w.timeFrom, to: w.timeTo })),
          robotCheck: x.robotCheck === true, phase: phase.get(x.id) ?? null,
        })),
      });
    },

    async switch_restaurant({ id, on }, { signal } = {}) {
      let name;
      const written = await changeRules(rules => {
        const x = restaurantIn(rules, id);
        name = x.name;
        if (x.enabled === on) return null;
        x.enabled = on;
        return rules;
      }, signal);
      return `${name} ${written ? 'is' : 'was already'} switched ${on ? 'on' : 'off'}.`;
    },

    async add_restaurant({ link, store_id: storeId }, { signal } = {}) {
      let res;
      try {
        res = await api.request('POST', '/api/restaurants', { body: { link, ...(storeId ? { storeId } : {}) }, timeoutMs: ADD_TIMEOUT_MS, signal });
      } catch (err) {
        throw err?.timedOut ? new Error(TOO_SLOW) : err;
      }
      const { status, body } = res;
      if (status === 201) {
        const x = body.restaurant;
        return `Added ${x.name} to the list with the id ${x.id}. It starts switched off, sending links only and in test mode.${x.schedule?.fastWindows?.length === 0 ? NO_RELEASE : ''}`;
      }
      if (status === 200 && Array.isArray(body?.choices)) {
        const named = body.choices.map(c => `${c.name} (store_id ${c.storeId})`).join(', ');
        return `That link's page serves more than one restaurant: ${named}. Ask the person which one they mean, then call add_restaurant again with the same link and that store_id.`;
      }
      if (status === 409) return [...(body?.errors ?? []), ...(body?.id ? [`Its id on the list is ${body.id}.`] : [])].join(' ');
      throw botError(res);
    },

    async set_wanted_times({ id, wants }, { signal } = {}) {
      let name;
      await changeRules(rules => {
        const x = restaurantIn(rules, id);
        name = x.name;
        x.wants = wants.map(w => ({ days: w.days, timeFrom: w.from, timeTo: w.to }));
        return rules;
      }, signal);
      return `The wanted days and times of ${name} are replaced.`;
    },

    // The bot decides the kinds and the end times, and answers with the words the chat gives for the same action.
    async pause({ until }, { signal } = {}) {
      return (await post('/api/pause', { kind: until }, signal)).body.text;
    },

    async resume(args, { signal } = {}) {
      return (await post('/api/resume', undefined, signal)).body.text;
    },

    async remove_restaurant({ id }, { signal } = {}) {
      const res = await api.request('DELETE', `/api/restaurants/${encodeURIComponent(id)}`, { signal });
      if (res.status !== 200) throw botError(res);
      return `Removed ${res.body.name ?? res.body.removed} from the list.`; // an older bot gives only the id
    },

    async show_status(args, { signal } = {}) {
      return JSON.stringify((await get('/api/status', signal)).body);
    },

    async list_catalog(args, { signal } = {}) {
      return JSON.stringify((await get('/api/catalog', signal)).body);
    },
  };
}
