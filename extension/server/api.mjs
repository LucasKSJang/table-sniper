// The bot's local dashboard API, as the extension calls it. The bot writes its address and this start's token to
// dashboard-token.json in its data folder (src/dashboard/token.mjs). A restarted bot has a new token, and its port may
// differ, so the file is read again after a 403 or a refused connection, and the call is made once more if it changed.
// The token goes only into the x-dashboard-token header: never into a message, an error or a log. Node's fetch sends no
// Origin header, which tells the dashboard the call comes from outside a browser. Only Node built-ins: the root suite
// tests this file without the extension's packages.
import fs from 'node:fs/promises';
import path from 'node:path';

const TOKEN_FILE = 'dashboard-token.json';
const NO_FILE = "Start the bot once, or set the data folder in the extension's settings.";
const BAD_FILE = "The bot's token file could not be read. Restart the bot, then try again.";
const REFUSED = "The bot did not accept the extension's token, even after reading the token file again. Restart the bot, then try again.";
const notRunning = url => `The bot is not running at ${url}.`;

// readFile(file, 'utf8') gives the file's text, or a promise of it.
export function createApi({ dataDir, fetch = globalThis.fetch, readFile = fs.readFile }) {
  let found = null; // { url, token } from the last read of the token file

  async function readTokenFile() {
    let text;
    try {
      text = await readFile(path.join(dataDir, TOKEN_FILE), 'utf8');
    } catch (err) {
      throw new Error(['ENOENT', 'ENOTDIR'].includes(err?.code) ? NO_FILE : BAD_FILE);
    }
    let file = null;
    try { file = JSON.parse(text); } catch { /* JSON.parse's own message can quote the token */ }
    if (typeof file?.url !== 'string' || typeof file?.token !== 'string') throw new Error(BAD_FILE);
    return { url: file.url, token: file.token };
  }

  // One call to the bot: its answer, or { refused: true } when nothing listens at the url. signal is the caller's, deadline
  // the call's time limit; both end the call, and the dashboard drops a request that closes before it answers.
  async function send(method, apiPath, { url, token }, { body, headers, signal, deadline }) {
    try {
      const res = await fetch(new URL(apiPath, url), {
        method,
        headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-dashboard-token': token },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
      const text = await res.text();
      let parsed = text;
      try { parsed = text ? JSON.parse(text) : null; } catch { /* not JSON: kept as text */ }
      return { status: res.status, body: parsed, headers: Object.fromEntries(res.headers) };
    } catch (err) {
      if (signal?.aborted) throw signal.reason; // the caller gave up, so nobody reads an answer
      if (deadline.aborted) throw Object.assign(new Error(notRunning(url)), { timedOut: true });
      if (err?.cause?.code === 'ECONNREFUSED') return { refused: true };
      throw new Error(notRunning(url));
    }
  }

  return {
    async request(method, apiPath, { body, headers = {}, timeoutMs = 10_000, signal } = {}) {
      const options = { body, headers, signal, deadline: AbortSignal.timeout(timeoutMs) };
      let used = (found ??= await readTokenFile());
      let res = await send(method, apiPath, used, options);
      if (res.refused || res.status === 403) {
        // Compared with what this call used, not with found, which a call made at the same time may have read already.
        const again = (found = await readTokenFile());
        if (again.url !== used.url || again.token !== used.token) res = await send(method, apiPath, (used = again), options);
      }
      if (res.refused) throw new Error(notRunning(used.url));
      if (res.status === 403) throw new Error(REFUSED);
      return res;
    },
  };
}
