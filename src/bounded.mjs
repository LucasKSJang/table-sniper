// A call that may never settle becomes an error after `ms`. playwright-core 1.64 sends newPage, newContext,
// close, title, locator.count and others with no timeout of their own, and one such call that Chrome never
// answers would keep a restaurant's loop silent for good, with no error and no alert. The caller then
// reports it the usual way (attach_failed, tickErrors, a link alert).
export function bounded(promise, ms, what) {
  let timer;
  const gaveUp = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer in ${ms / 1000} s`)), ms);
  });
  return Promise.race([promise, gaveUp]).finally(() => clearTimeout(timer));
}
