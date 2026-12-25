import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNtfyChannel, newNtfyTopic } from '../src/channels/ntfy.mjs';
import { msg } from '../src/messages.mjs';

const TOPIC = 'tAbLeSnIpEr-InVeNtEd_tOpIc_0123456';
const alert = over => ({ kind: 'slotAlert', title: 'Carbone', text: '[Carbone] hi', link: null, photo: null, buttons: null, menu: false, ...over });

function fake(status = 200, body = '{}') {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { status, statusText: 'Too Many Requests', text: async () => body };
  };
  return { calls, fetchImpl };
}

test('ntfy posts JSON to the server root with title, click and high priority for a table', async () => {
  const { calls, fetchImpl } = fake();
  const ch = createNtfyChannel({ topic: TOPIC, fetchImpl });
  assert.equal(ch.name, 'ntfy');
  assert.equal(ch.photos, false);
  assert.equal(ch.listen, undefined);
  await ch.send(alert({ text: '[Carbone] 🍽 A table opened.\nhttps://example.test/book', link: 'https://example.test/book', photo: '/tmp/x.png' }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://ntfy.sh/');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    topic: TOPIC, title: 'Carbone', message: '🍽 A table opened.\nhttps://example.test/book', priority: 4, click: 'https://example.test/book',
  });
});

test('NTFY_SERVER is used with or without a trailing slash', async () => {
  for (const server of ['https://ntfy.example.test', 'https://ntfy.example.test/']) {
    const { calls, fetchImpl } = fake();
    await createNtfyChannel({ topic: TOPIC, server, fetchImpl }).send(alert());
    assert.equal(calls[0].url, 'https://ntfy.example.test/');
  }
});

test('an alert with buttons sends a push user to the dashboard; others use the default priority', async () => {
  const { calls, fetchImpl } = fake();
  const ch = createNtfyChannel({ topic: TOPIC, fetchImpl });
  await ch.send(alert({ kind: 'approval', text: '[Carbone] Book it?', buttons: [[{ label: 'Yes', action: 'y' }]] }));
  await ch.send(alert({ kind: 'status', text: '[Carbone] All quiet.' }));
  const [a, s] = calls.map(c => JSON.parse(c.init.body));
  assert.equal(a.priority, 4);
  assert.equal('click' in a, false);
  assert.ok(a.message.endsWith('\n\n' + msg.answerOnDashboard()));
  assert.equal(s.priority, 3);
  assert.equal('click' in s, false);
});

test('ntfy carries any title in JSON and cuts the message at 4096 bytes', async () => {
  const { calls, fetchImpl } = fake();
  const ch = createNtfyChannel({ topic: TOPIC, fetchImpl });
  await ch.send(alert({ title: 'Café Señor 🍣', text: '[Café Señor 🍣] ' + 'é'.repeat(3000) }));
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.title, 'Café Señor 🍣');
  assert.ok(Buffer.byteLength(body.message) <= 4096);
  assert.ok(body.message.endsWith('…'));
  assert.ok(!body.message.includes('\uFFFD'));
});

test('a refused publish throws at once; a dropped connection is tried again', async () => {
  const refused = fake(429, JSON.stringify({ error: 'limit reached' }));
  await assert.rejects(createNtfyChannel({ topic: TOPIC, fetchImpl: refused.fetchImpl, retryMs: [1, 1], sleep: async () => {} }).send(alert()), /429.*limit reached/);
  assert.equal(refused.calls.length, 1);

  let n = 0;
  const fetchImpl = async () => {
    if (++n <= 2) throw new Error('fetch failed');
    return { status: 200, statusText: 'OK', text: async () => '{}' };
  };
  await createNtfyChannel({ topic: TOPIC, fetchImpl, retryMs: [1, 1], sleep: async () => {} }).send(alert());
  assert.equal(n, 3);
});

test('newNtfyTopic gives 32 random url-safe characters', () => {
  const a = newNtfyTopic();
  assert.match(a, /^[A-Za-z0-9_-]{32}$/);
  assert.notEqual(a, newNtfyTopic());
});
