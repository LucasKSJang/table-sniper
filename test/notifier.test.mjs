import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier, scopedNotifier, startListening } from '../src/notifier.mjs';

// A channel that records each alert it is given. fail: throws on every send; failPhoto: throws on a photo only.
function fakeChannel(name, { photos = true, fail, failPhoto, listen } = {}) {
  const sent = [];
  return {
    name, photos, sent,
    send: async alert => {
      if (fail) throw new Error(fail);
      if (failPhoto && alert.photo) throw new Error(failPhoto);
      sent.push(alert);
    },
    ...(listen ? { listen } : {}),
  };
}
const texts = c => c.sent.map(a => a.text);

// A channel whose sends wait for the test: finish(i) delivers its i-th send, fail(i, error) fails it.
function slowChannel(name, { photos = true } = {}) {
  const calls = [];
  return {
    name, photos, calls,
    send: alert => new Promise((resolve, reject) => { calls.push({ alert, resolve, reject }); }),
    finish: (i = 0) => calls[i].resolve(),
    fail: (i = 0, error = 'down') => calls[i].reject(new Error(error)),
  };
}

const PENDING = Symbol('pending');
// What `promise` has settled to once every callback already due has run, or PENDING while it has not.
const soon = promise => Promise.race([promise, new Promise(resolve => setImmediate(() => resolve(PENDING)))]);

test('repeated alerts of one kind are muted for 30 minutes', async () => {
  let now = 0;
  const tg = fakeChannel('telegram');
  const n = createNotifier({ channels: [tg], now: () => now });
  await n.send('login', 'a');
  await n.send('login', 'b');
  now += 30 * 60_000;
  await n.send('login', 'c');
  assert.deepEqual(texts(tg), ['a', 'c']);
});

test('must-see kinds are never muted', async () => {
  const tg = fakeChannel('telegram');
  const n = createNotifier({ channels: [tg], now: () => 0 });
  for (const k of ['approval', 'approval', 'booked', 'booked', 'testStop', 'released', 'confirmFailed', 'crashed', 'status']) await n.send(k, k);
  assert.equal(tg.sent.length, 9);
});

test('every alert goes to every channel, and delivered means any channel took it', async () => {
  const logs = [];
  const telegram = fakeChannel('telegram');
  const discord = fakeChannel('discord', { fail: 'down' });
  const ntfy = fakeChannel('ntfy');
  const n = createNotifier({ channels: [telegram, discord, ntfy], log: e => logs.push(e) });
  assert.deepEqual(await n.send('slotAlert', 'x'), ['telegram']);
  await n.idle();
  assert.deepEqual(n.names, ['telegram', 'discord', 'ntfy']);
  assert.equal(telegram.sent.length, 1);
  assert.equal(ntfy.sent.length, 1);
  assert.deepEqual(logs, [{ kind: 'notify_failed', alert: 'slotAlert', channel: 'discord', error: 'down' }]);
  const none = createNotifier({ channels: [fakeChannel('telegram', { fail: 'a' }), fakeChannel('discord', { fail: 'b' }), fakeChannel('ntfy', { fail: 'c' })] });
  assert.equal(await none.send('slotAlert', 'x'), null);
});

// Were an alert to wait for the slowest app, a dead second app would hold back every alert by about 30 s, and an
// approval's tap on the quick app would find nothing waiting for it.
test('an alert counts as sent once one app has it, and idle waits for the others', async () => {
  const slow = slowChannel('discord');
  const n = createNotifier({ channels: [fakeChannel('telegram'), slow] });
  assert.deepEqual(await soon(n.send('approval', 'x')), ['telegram']);
  assert.equal(slow.calls.length, 1); // the slow app has it too, still going
  const idle = n.idle();
  assert.equal(await soon(idle), PENDING);
  slow.finish();
  assert.equal(await soon(idle), undefined);
});

test('an app that fails at once leaves the answer to one that delivers later', async () => {
  const logs = [];
  const later = slowChannel('discord');
  const n = createNotifier({ channels: [fakeChannel('telegram', { fail: 'down' }), later], log: e => logs.push(e) });
  const sent = n.send('slotAlert', 'x');
  assert.equal(await soon(sent), PENDING);
  later.finish();
  assert.deepEqual(await sent, ['discord']);
  assert.deepEqual(logs, [{ kind: 'notify_failed', alert: 'slotAlert', channel: 'telegram', error: 'down' }]);
});

test('an alert counts as undelivered only once every app has failed, and each failure is logged', async () => {
  const logs = [];
  const later = slowChannel('ntfy', { photos: false });
  const n = createNotifier({ channels: [fakeChannel('telegram', { fail: 'a' }), fakeChannel('discord', { fail: 'b' }), later],
    log: e => logs.push(e) });
  const sent = n.send('slotAlert', 'x');
  assert.equal(await soon(sent), PENDING);
  later.fail(0, 'c');
  assert.equal(await sent, null);
  assert.deepEqual(logs.map(l => [l.kind, l.channel, l.error]),
    [['notify_failed', 'telegram', 'a'], ['notify_failed', 'discord', 'b'], ['notify_failed', 'ntfy', 'c']]);
});

// Even a log that throws (a full disk) after the answer must not escape: nobody awaits the deliveries still going.
test('a slow app that fails after another delivered is logged, and nothing is left unhandled', async t => {
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  const logs = [];
  const slow = slowChannel('discord');
  const n = createNotifier({ channels: [fakeChannel('telegram'), slow], log: e => { logs.push(e); throw new Error('disk full'); } });
  assert.deepEqual(await soon(n.send('slotAlert', 'x')), ['telegram']);
  assert.deepEqual(logs, []);
  slow.fail(0, 'gateway closed');
  await n.idle();
  await new Promise(resolve => setImmediate(resolve)); // an unhandled rejection is reported once the microtasks have run
  assert.deepEqual(logs, [{ kind: 'notify_failed', alert: 'slotAlert', channel: 'discord', error: 'gateway closed' }]);
  assert.deepEqual(unhandled, []);
});

test('idle waits for every delivery still going, whichever send started it, also through a scoped notifier', async () => {
  const slow = slowChannel('discord');
  const n = createNotifier({ channels: [fakeChannel('telegram'), slow] });
  const carbone = scopedNotifier(n, { scope: 'carbone', name: () => 'Carbone' });
  assert.equal(await soon(n.idle()), undefined); // nothing going: at once
  assert.deepEqual(await soon(n.send('slotAlert', 'a')), ['telegram']);
  assert.deepEqual(await soon(carbone.send('slotAlert', 'b')), ['telegram']);
  const idle = carbone.idle();
  slow.finish(1);
  assert.equal(await soon(idle), PENDING); // the first is still going
  slow.finish(0);
  assert.equal(await soon(idle), undefined);
});

test('a muted alert reaches no channel', async () => {
  const tg = fakeChannel('telegram');
  const dc = fakeChannel('discord');
  const n = createNotifier({ channels: [tg, dc], now: () => 0 });
  assert.deepEqual(await n.send('login', 'a'), ['telegram']);
  assert.equal(await n.send('login', 'b'), null);
  assert.deepEqual([texts(tg), texts(dc)], [['a'], ['a']]);
});

test('a photo goes only to channels that take photos, and a failed photo falls back to text there', async () => {
  const logs = [];
  const tg = fakeChannel('telegram');
  const flaky = fakeChannel('discord', { failPhoto: 'no file' });
  const plain = fakeChannel('ntfy', { photos: false });
  const n = createNotifier({ channels: [tg, flaky, plain], log: e => logs.push(e) });
  assert.deepEqual(await n.send('approval', 'cap', { photo: 'x.png' }), ['telegram']);
  await n.idle();
  assert.deepEqual([tg.sent[0].photo, flaky.sent[0].photo, plain.sent[0].photo], ['x.png', null, null]);
  assert.equal(flaky.sent[0].text, 'cap');
  assert.deepEqual(logs, [{ kind: 'notify_photo_failed', alert: 'approval', channel: 'discord', error: 'no file' }]);
});

test('the buttons of an alert survive the fallback from a failed photo', async () => {
  const buttons = [[{ label: 'Booked', action: 'did:h1' }, { label: 'Not booked', action: 'no:h1' }]];
  const flaky = fakeChannel('discord', { failPhoto: 'no file' });
  const n = createNotifier({ channels: [flaky], log: () => {} });
  await n.send('approval', 'cap', { photo: 'x.png', buttons });
  assert.equal(flaky.sent.length, 1);
  assert.equal(flaky.sent[0].photo, null);
  assert.deepEqual(flaky.sent[0].buttons, buttons);
});

test('a Telegram failure is logged and never thrown', async () => {
  const logs = [];
  const n = createNotifier({ channels: [fakeChannel('telegram', { fail: 'down' })], log: e => logs.push(e) });
  assert.equal(await n.send('login', 'x'), null);
  assert.equal(logs[0].kind, 'notify_failed');
});

test('the alert carries kind, title, text, link, buttons, the words for apps without buttons, and menu', async () => {
  const tg = fakeChannel('telegram');
  const n = createNotifier({ channels: [tg] });
  const buttons = [[{ label: 'I booked it', action: 'did:h1' }]];
  await n.send('handoff', 'txt', { link: 'https://example.test/b', buttons, noButtons: 'elsewhere' });
  await n.send('status', 'txt');
  assert.deepEqual(tg.sent, [
    { kind: 'handoff', title: 'table-sniper', text: 'txt', link: 'https://example.test/b', photo: null, buttons, noButtons: 'elsewhere', menu: false },
    { kind: 'status', title: 'table-sniper', text: 'txt', link: null, photo: null, buttons: null, noButtons: null, menu: false },
  ]);
});

// The question about a table names a button only where the person can see one.
test('the notifier knows whether one of the apps shows buttons: one that the person can answer in does', () => {
  const has = (...channels) => createNotifier({ channels }).hasButtons;
  assert.equal(has(fakeChannel('slack'), fakeChannel('telegram', { listen: async () => {} })), true);
  assert.equal(has(fakeChannel('slack'), fakeChannel('ntfy')), false);
  assert.equal(has(), false);
});

test('with no channel the alert is printed and counts as undelivered', async () => {
  const lines = [];
  const orig = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try {
    assert.equal(await createNotifier({ channels: [] }).send('login', 'hello'), null);
  } finally { console.log = orig; }
  assert.deepEqual(lines, ['[alerts off] hello']);
});

test('startListening hands every two-way channel the stop signal', async () => {
  const calls = [];
  const two = fakeChannel('telegram', { listen: (onUpdate, opts) => new Promise(resolve => {
    calls.push({ onUpdate, signal: opts.signal });
    opts.signal.addEventListener('abort', () => resolve());
  }) });
  const one = fakeChannel('ntfy');
  const onUpdate = () => {};
  const controller = new AbortController();
  startListening([two, one], onUpdate, { signal: controller.signal });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].onUpdate, onUpdate);
  assert.ok(calls[0].signal instanceof AbortSignal);
  assert.equal(calls[0].signal.aborted, false);
  controller.abort();
  assert.equal(calls[0].signal.aborted, true);
  const logs = [];
  const bad = fakeChannel('telegram', { listen: async () => { throw new Error('boom'); } });
  startListening([bad], onUpdate, { signal: controller.signal, log: l => logs.push(l) });
  await new Promise(r => setImmediate(r));
  assert.deepEqual(logs, ['telegram stopped listening: boom']);
});

// Every refused hold and every link alert is a real opportunity, so none is muted.
test('refused and slot alerts are never muted', async () => {
  const tg = fakeChannel('telegram');
  const n = createNotifier({ channels: [tg], now: () => 0 });
  for (const k of ['refused', 'refused', 'slotAlert', 'slotAlert']) await n.send(k, k);
  assert.equal(tg.sent.length, 4);
});

// An uncertain booking and a hold error each carry a live slot, so neither is muted.
test('uncertain and holdError alerts are never muted', async () => {
  const tg = fakeChannel('telegram');
  const n = createNotifier({ channels: [tg], now: () => 0 });
  for (const k of ['uncertain', 'uncertain', 'holdError', 'holdError']) await n.send(k, k);
  assert.equal(tg.sent.length, 4);
});

// Every found slot is a live chance, so its link is never muted.
test('slot-found links are never muted', async () => {
  const tg = fakeChannel('telegram');
  const n = createNotifier({ channels: [tg], now: () => 0 });
  for (const k of ['slotFound', 'slotFound']) await n.send(k, k);
  assert.equal(tg.sent.length, 2);
});

// One restaurant's muted alert must not mute another's.
test('a scope keeps one restaurant\'s muted alerts from muting another\'s', async () => {
  const tg = fakeChannel('telegram');
  const n = createNotifier({ channels: [tg], now: () => 0 });
  await n.send('login', 'a', { scope: 'eightysix' });
  await n.send('login', 'b', { scope: 'carbone' });
  await n.send('login', 'c', { scope: 'carbone' });
  assert.deepEqual(texts(tg), ['a', 'b']);
});

test('a scoped notifier puts the restaurant name in front and in the title', async () => {
  const tg = fakeChannel('telegram');
  const n = createNotifier({ channels: [tg], now: () => 0 });
  let name = 'Carbone';
  const c = scopedNotifier(n, { scope: 'carbone', name: () => name });
  assert.deepEqual(c.names, ['telegram']);
  assert.equal(c.hasButtons, n.hasButtons);
  await c.send('approval', '🍽 A table is on hold for you!', { buttons: [] });
  assert.equal(tg.sent[0].title, 'Carbone');
  name = 'Carbone NYC';
  await c.send('login', 'x');
  await n.send('login', 'y', { scope: 'eightysix' });
  assert.deepEqual(texts(tg), ['[Carbone] 🍽 A table is on hold for you!', '[Carbone NYC] x', 'y']);
  assert.deepEqual(tg.sent[0].buttons, []);
});

// The hand-off, its answer, the captcha notice and the double-booking guard must always reach the user.
test('hand-off, booked-by-hand, watching-again, not-booked-yet, captcha and already-booked alerts are never muted', async () => {
  const tg = fakeChannel('telegram');
  const n = createNotifier({ channels: [tg], now: () => 0 });
  for (const k of ['handoff', 'handoff', 'manualBooked', 'manualBooked', 'watchAgain', 'watchAgain', 'notYet', 'notYet', 'captcha', 'captcha', 'alreadyBooked', 'alreadyBooked']) await n.send(k, k);
  assert.equal(tg.sent.length, 12);
});

