// The bot Chrome as Playwright sees it over one connection (2026-12-12): the normal (logged-in) context, the
// contexts the bot makes, and a DevTools session. Chrome reports a tab the session opened as a Playwright page a
// moment later (`report: 'early'`: before it answers the call; 'never': not at all). A context closes with its
// tabs, and a closed tab tells its 'close' listeners. A tab of a context another connection made (addForeignTab)
// is listed with the normal context, as Playwright lists it, and so is a tab of an incognito window (a context
// Chrome made itself). namesDefault: Chrome names its default context in Target.getBrowserContexts, as Chrome 158
// does. flakyIds: tabs whose id cannot be read the first time.
export function botChrome({ report = 'later', namesDefault = true } = {}) {
  const sent = [];
  const made = [];
  const contexts = new Map();
  const flakyIds = new Set();
  const disconnectedFns = [];
  let n = 0;
  let connected = true;
  const mkPage = (targetId, contextId) => {
    const handlers = {};
    const p = {
      targetId, contextId, closed: false, at: 'about:blank',
      url: () => p.at,
      goto: async u => { p.at = u; },
      on: (ev, fn) => { (handlers[ev] ??= []).push(fn); },
      off: (ev, fn) => { const l = handlers[ev] ?? []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
      isClosed: () => p.closed,
      close: async () => {
        if (p.closed) return;
        p.closed = true;
        for (const f of [...(handlers.close ?? [])]) f();
      },
    };
    return p;
  };
  const context = (id, options = {}) => {
    const c = {
      id, options, list: [], waiters: [], closeFns: [], closed: false,
      pages: () => c.list.filter(p => !p.closed),
      on: (ev, fn) => { if (ev === 'close') c.closeFns.push(fn); },
      newCDPSession: async p => {
        if (flakyIds.delete(p.targetId)) throw new Error('Protocol error (Target.attachToTarget): No target with given id found');
        return { send: async () => ({ targetInfo: { targetId: p.targetId, browserContextId: p.contextId } }), detach: async () => {} };
      },
      waitForEvent: (_ev, { predicate, timeout = 30_000 }) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => { c.waiters.splice(c.waiters.indexOf(w), 1); reject(new Error('Timeout while waiting for event "page"')); }, timeout);
        const w = async p => { if (await predicate(p)) { c.waiters.splice(c.waiters.indexOf(w), 1); clearTimeout(timer); resolve(p); } };
        c.waiters.push(w);
      }),
      add: (targetId, contextId = id) => {
        const p = mkPage(targetId, contextId);
        c.list.push(p);
        for (const w of [...c.waiters]) w(p);
        return p;
      },
      newPage: async () => c.add(`P${++n}`),
      close: async () => {
        if (c.closed) return;
        c.closed = true;
        for (const p of c.pages()) await p.close();
        for (const f of c.closeFns) f();
      },
    };
    contexts.set(id, c);
    return c;
  };
  const normal = context('NORMAL');
  const session = {
    send: async (method, params = {}) => {
      sent.push([method, params]);
      if (method === 'Target.getBrowserContexts') return { browserContextIds: [...made], ...(namesDefault ? { defaultBrowserContextId: 'NORMAL' } : {}) };
      if (method === 'Target.getTargets') {
        return { targetInfos: [...contexts.values()].flatMap(c => c.pages().map(p => ({ type: 'page', targetId: p.targetId, browserContextId: p.contextId }))) };
      }
      if (method === 'Target.createTarget') {
        const targetId = `T${++n}`;
        const into = contexts.get(params.browserContextId) ?? normal; // a context Playwright did not make: listed with the normal one
        if (report === 'early') into.add(targetId, params.browserContextId);
        else if (report === 'later') setTimeout(() => into.add(targetId, params.browserContextId), 0);
        return { targetId };
      }
      return {};
    },
  };
  const browser = {
    isConnected: () => connected,
    contexts: () => [normal],
    newContext: async options => { const id = `C${made.length + 1}`; made.push(id); return context(id, options); },
    newBrowserCDPSession: async () => session,
    on: (ev, fn) => { if (ev === 'disconnected') disconnectedFns.push(fn); },
    off: (ev, fn) => { const i = disconnectedFns.indexOf(fn); if (ev === 'disconnected' && i >= 0) disconnectedFns.splice(i, 1); },
  };
  const opened = () => sent.filter(s => s[0] === 'Target.createTarget').map(s => s[1]);
  const addForeignTab = ({ url = 'about:blank', contextId = 'OTHER' } = {}) => {
    if (!made.includes(contextId)) made.push(contextId);
    const p = normal.add(`F${++n}`, contextId);
    p.at = url;
    return p;
  };
  return { browser, session, sent, normal, made, contexts, flakyIds, opened, addForeignTab,
    disconnect: () => { connected = false; for (const f of [...disconnectedFns]) f(); } };
}
