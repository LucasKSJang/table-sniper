import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNtfyChannel, isNtfyTopic, newNtfyTopic } from '../src/channels/ntfy.mjs';

const TOPIC = 'tAbLeSnIpEr-InVeNtEd_tOpIc_0123456';
const alert = over => ({ kind: 'slotAlert', title: 'Carbone', text: '[Carbone] hi', link: null, photo: null, buttons: null, noButtons: null, menu: false, ...over });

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

test('an alert that asks says where to answer without buttons; others use the default priority', async () => {
  const { calls, fetchImpl } = fake();
  const ch = createNtfyChannel({ topic: TOPIC, fetchImpl });
  await ch.send(alert({ kind: 'approval', text: '[Carbone] Book it?', buttons: [[{ label: 'Yes', action: 'y' }]], noButtons: 'Answer on the dashboard.' }));
  await ch.send(alert({ kind: 'status', text: '[Carbone] All quiet.' }));
  const [a, s] = calls.map(c => JSON.parse(c.init.body));
  assert.equal(a.priority, 4);
  assert.equal('click' in a, false);
  assert.equal(a.message, 'Book it?\n\nAnswer on the dashboard.');
  assert.equal(s.priority, 3);
  assert.equal('click' in s, false);
});

// The link of a table is as good without [I booked it].
test('an alert whose buttons are no question reaches a push user as its text alone', async () => {
  const { calls, fetchImpl } = fake();
  await createNtfyChannel({ topic: TOPIC, fetchImpl }).send(alert({ text: '[Carbone] Table open', buttons: [[{ label: 'Yes', action: 'y' }]] }));
  assert.equal(JSON.parse(calls[0].init.body).message, 'Table open');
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

// People type it on their phone, and it is all that keeps strangers out: 16 of 20 letters are 69 bits.
test('newNtfyTopic gives four groups of four random letters, without those that make words or look like a digit', () => {
  const topics = Array.from({ length: 200 }, newNtfyTopic);
  for (const topic of topics) assert.match(topic, /^[bcdfghjkmnpqrstvwxyz]{4}(-[bcdfghjkmnpqrstvwxyz]{4}){3}$/);
  assert.equal(new Set(topics).size, topics.length);
  assert.equal(new Set(topics.join('').replaceAll('-', '')).size, 20, 'each of these letters comes up');
});

test('a topic will do when the setup made it, today or earlier, or when it is as long as a password', () => {
  const [ours, earlier] = [newNtfyTopic(), 'kT3_vQ9-xW2mZ7bN4pL8cR5dF6gH1jS0'];
  for (const topic of [ours, earlier, 'a'.repeat(64)]) assert.equal(isNtfyTopic(topic), true, topic);
  for (const topic of ['', 'short', 'table-sniper-alerts', 'my-restaurant-bot-2026', ours.slice(0, -1), `${ours}x`, ours.toUpperCase(), ours.replaceAll('-', ''),
    'love-food-bots-here', 'a'.repeat(31), 'a'.repeat(65), `${earlier}!`, `${ours}\n`]) assert.equal(isNtfyTopic(topic), false, topic);
});
