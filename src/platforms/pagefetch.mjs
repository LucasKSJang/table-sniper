// fetch() run inside a page, so requests carry that page's origin (and its cookies unless the
// caller passes credentials: 'omit'). A network error comes back as status 0. A page that does not
// answer throws, like a closed one: a renderer Windows left suspended never answers, and
// page.evaluate has no timeout of its own, so the tick would hang with no error and no alert.
export function pageFetch(page, url, init = {}, { timeoutMs = 30_000 } = {}) {
  let timer;
  const gaveUp = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the page did not answer in ${timeoutMs / 1000} s`)), timeoutMs);
  });
  const answer = page.evaluate(async ({ url, init }) => {
    const t0 = performance.now();
    try {
      const r = await fetch(url, { credentials: 'include', ...init });
      return { status: r.status, text: await r.text(), ms: Math.round(performance.now() - t0), retryAfter: r.headers.get('retry-after') };
    } catch (e) {
      return { status: 0, text: String(e), ms: Math.round(performance.now() - t0) };
    }
  }, { url, init });
  return Promise.race([answer, gaveUp]).finally(() => clearTimeout(timer));
}

// Retry-After is a number of seconds or an HTTP date. The bot asks nothing before then.
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null) return null;
  const v = String(value).trim();
  if (/^\d+$/.test(v)) return Number(v);
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.max(0, Math.round((at - now) / 1000));
}
