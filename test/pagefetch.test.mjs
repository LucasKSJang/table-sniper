import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageFetch } from '../src/platforms/pagefetch.mjs';

// A renderer that Windows left suspended never answers, and page.evaluate has no timeout of its own. A
// tick on such a watch tab would hang for good, with no error and no alert.
test('pageFetch gives up on a page that never answers instead of hanging the tick', { timeout: 2000 }, async () => {
  const page = { evaluate: () => new Promise(() => {}) };
  await assert.rejects(() => pageFetch(page, 'https://example.test/x', {}, { timeoutMs: 20 }), /did not answer/);
});

test('pageFetch returns what the page answers in time', async () => {
  const page = { evaluate: async () => ({ status: 200, text: '{}', ms: 3 }) };
  assert.deepEqual(await pageFetch(page, 'https://example.test/x', {}, { timeoutMs: 1000 }), { status: 200, text: '{}', ms: 3 });
});
