// Waits between attempts when the connection itself fails. The first TLS connection to api.telegram.org is
// sometimes reset (ECONNRESET, seen live), and a drop of the network lasts longer: three tries within 2
// seconds were not enough, so a send keeps trying for about half a minute.
export const NET_RETRY_MS = [500, 1500, 4000, 8000, 15000];
export const realSleep = ms => new Promise(r => setTimeout(r, ms));

// attempt(signal) makes one request and reads its body; it gives up after timeoutMs. A throw (no connection,
// no answer in time, an unreadable body) is tried again after retryMs[i]; the last error is thrown once
// retryMs is used up or `signal` aborts. What the server said is checked by the caller, so it is never retried.
export async function withNetRetry(attempt, { retryMs = NET_RETRY_MS, timeoutMs, signal, sleep = realSleep }) {
  for (let i = 0; ; i++) {
    try {
      const attemptSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
      return await attempt(attemptSignal);
    } catch (err) {
      if (signal?.aborted || i >= retryMs.length) throw err;
      await sleep(retryMs[i]);
    }
  }
}
