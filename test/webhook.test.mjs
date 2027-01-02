import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDiscordWebhook, createSlackChannel, discordAddress, slackAddress } from '../src/channels/webhook.mjs';

// Invented addresses. They are put together here, because GitHub refuses a push with something that looks like a real one.
const SLACK = ['https://hooks.slack.com/services', 'TINVENTED', 'BINVENTED', 'anInventedSecretOfSlack0'].join('/');
const DISCORD = ['https://discord.com/api/webhooks', '123456789012345678', 'an-Invented_secret-of-Discord-0123456789'].join('/');
const alert = over => ({ kind: 'slotAlert', title: 'Carbone', text: '[Carbone] hi', link: null, photo: null, buttons: null, noButtons: null, menu: false, ...over });

// A service that gives these answers in turn, the last one again and again: a status with a body and headers, or an Error when there
// is no answer. naps holds the waits in between, in milliseconds.
function service(...answers) {
  const calls = [];
  const naps = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer instanceof Error) throw answer;
    const { status = 200, body = 'ok', headers = {} } = answer;
    return { status, statusText: 'Something', headers: new Headers(headers), text: async () => body };
  };
  return { calls, naps, options: { fetchImpl, sleep: async ms => { naps.push(ms); } } };
}
const both = [['Slack', createSlackChannel, SLACK], ['Discord', createDiscordWebhook, DISCORD]];

test('an address is found in what was pasted with it', () => {
  for (const around of [a => a, a => ` ${a} `, a => `"${a}".`, a => `<${a}>`, a => `WEBHOOK_URL=${a}`, a => `${a}${a}`,
    a => `curl -X POST -H 'Content-type: application/json' --data '{"text":"Hello, World!"}' ${a}`]) { // the sample that Slack shows
    assert.equal(slackAddress(around(SLACK)), SLACK);
    assert.equal(discordAddress(around(DISCORD)), DISCORD);
  }
});

test('another address, or one that was cut short, is none', () => {
  for (const pasted of ['', 'https://hooks.slack.com/services/', SLACK.slice(0, SLACK.lastIndexOf('/')), SLACK.slice(0, -12), SLACK.replace('https', 'http'),
    SLACK.replace('.com', '.com.example.org'), SLACK.replace('services', 'triggers'), 'https://api.slack.com/apps/A0INVENTED/incoming-webhooks', DISCORD]) {
    assert.equal(slackAddress(pasted), undefined, pasted);
  }
  for (const pasted of ['', 'https://discord.com/api/webhooks/', DISCORD.slice(0, DISCORD.lastIndexOf('/')), DISCORD.slice(0, -25), DISCORD.replace('https', 'http'),
    DISCORD.replace('discord', 'discord-gifts'), 'https://discord.com/channels/123456789012345678/223456789012345678', SLACK]) {
    assert.equal(discordAddress(pasted), undefined, pasted);
  }
});

// The older host sends a post elsewhere, where it arrives as a mere visit. The test versions of the app have hosts of their own.
test("Discord's address is the same whichever Discord it was copied from", () => {
  for (const host of ['discord.com', 'discordapp.com', 'ptb.discord.com', 'canary.discord.com']) {
    assert.equal(discordAddress(DISCORD.replace('discord.com', host)), DISCORD, host);
  }
  for (const pasted of [DISCORD.replace('/api/', '/api/v10/'), `${DISCORD}?wait=true`, `${DISCORD}/github`]) assert.equal(discordAddress(pasted), DISCORD, pasted);
});

test('Slack gets the alert as text, with its signs written the way Slack asks for, and no previews', async () => {
  const s = service({});
  const ch = createSlackChannel({ url: SLACK, ...s.options });
  assert.deepEqual([ch.name, ch.photos, ch.listen], ['slack', false, undefined]);
  await ch.send(alert({ text: '[Salt & <Smoke>] 🍽 Table open.\nBook it: https://example.test/book?day=1&seats=2', link: 'https://example.test/book?day=1&seats=2', photo: '/tmp/x.png' }));
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].url, SLACK);
  assert.equal(s.calls[0].init.method, 'POST');
  assert.equal(s.calls[0].init.headers['content-type'], 'application/json');
  assert.deepEqual(s.calls[0].body, {
    text: '[Salt &amp; &lt;Smoke&gt;] 🍽 Table open.\nBook it: https://example.test/book?day=1&amp;seats=2\n<!channel>', unfurl_links: false, unfurl_media: false,
  });
});

// Many people let Slack ring for mentions alone. The mention comes last, so that the notification starts with the restaurant.
test('every alert in Slack mentions the channel, at its end', async () => {
  const s = service({});
  const ch = createSlackChannel({ url: SLACK, ...s.options });
  for (const kind of ['slotAlert', 'approval', 'status']) await ch.send(alert({ kind }));
  for (const { body } of s.calls) assert.equal(body.text, '[Carbone] hi\n<!channel>');
});

test('Discord gets the same words as from a bot there, and they ping nobody', async () => {
  const s = service({ status: 204, body: '' });
  const ch = createDiscordWebhook({ url: DISCORD, ...s.options });
  assert.deepEqual([ch.name, ch.photos, ch.listen], ['discord', false, undefined]);
  await ch.send(alert({ text: '[Salt & Smoke] @everyone\nhttps://example.test/book' }));
  assert.equal(s.calls[0].url, DISCORD.replace('/api/', '/api/v10/'), 'the version is named, or the waits below can be a thousand times too long');
  assert.equal(s.calls[0].init.method, 'POST');
  assert.equal(s.calls[0].init.headers['content-type'], 'application/json');
  assert.deepEqual(s.calls[0].body, { content: '[Salt & Smoke] @everyone\nhttps://example.test/book', allowed_mentions: { parse: [] } });
  // Discord asks every program for a name of this form, and turns some away that have none.
  assert.match(s.calls[0].init.headers['user-agent'], /^DiscordBot \(https:\/\/\S+, [\d.]+\)$/);
});

test('a long alert reaches Discord in parts, one after the other', async () => {
  const lines = Array.from({ length: 60 }, (_, i) => `${String(i).padStart(2, '0')} ${'x'.repeat(60)}`);
  const s = service({ status: 204, body: '' });
  await createDiscordWebhook({ url: DISCORD, ...s.options }).send(alert({ text: lines.join('\n') }));
  assert.ok(s.calls.length > 1);
  for (const { body } of s.calls) assert.ok(body.content.length <= 2000);
  assert.equal(s.calls.map(c => c.body.content).join('\n'), lines.join('\n'));
});

// The alert says what to do without its buttons. The link of a table is as good without [I booked it], and then it says nothing.
test('in place of the buttons comes what the alert says for apps without any, and nothing where it says nothing', async () => {
  const buttons = [[{ label: 'Yes', action: 'y' }]];
  for (const [label, create, url] of both) {
    const s = service({}, {});
    const channel = create({ url, ...s.options });
    await channel.send(alert({ kind: 'approval', text: 'Book it?', buttons, noButtons: 'Answer on the dashboard.' }));
    await channel.send(alert({ text: 'Table open', buttons }));
    const [asks, tells] = s.calls.map(c => (c.body.text ?? c.body.content).replace('\n<!channel>', ''));
    assert.equal(asks, 'Book it?\n\nAnswer on the dashboard.', label);
    assert.equal(tells, 'Table open', label);
  }
});

test('a dropped connection and a service in trouble are tried again', async () => {
  for (const [label, create, url] of both) {
    const s = service(new Error('fetch failed'), { status: 503, body: 'unavailable' }, {});
    await create({ url, ...s.options, retryMs: [1, 2, 3] }).send(alert());
    assert.deepEqual([s.calls.length, s.naps], [3, [1, 2]], label);
    const down = service({ status: 502, body: '<html>Bad Gateway</html>' });
    await assert.rejects(create({ url, ...down.options, retryMs: [1, 2] }).send(alert()), { message: `${label} answered 502: Something` });
    assert.equal(down.calls.length, 3);
  }
});

// The sign-in page of a hotel's network, say.
test('a web page that comes back in place of the answer is none', async () => {
  for (const [label, create, url] of both) {
    const page = { status: 200, body: '<!doctype html><title>Welcome</title>' };
    const s = service(page, {});
    await create({ url, ...s.options, retryMs: [1, 2] }).send(alert());
    assert.equal(s.calls.length, 2, `${label}: tried again`);
    const stuck = service(page);
    await assert.rejects(create({ url, ...stuck.options, retryMs: [1] }).send(alert()), { message: `no answer from ${label}, but a web page` });
  }
});

test('what the service refuses is said once, in its words', async () => {
  for (const [create, url, status, body, message] of [
    [createSlackChannel, SLACK, 404, 'no_service', 'Slack answered 404: no_service'],
    [createSlackChannel, SLACK, 403, 'action_prohibited', 'Slack answered 403: action_prohibited'],
    [createDiscordWebhook, DISCORD, 404, '{"message": "Unknown Webhook", "code": 10015}', 'Discord answered 404: Unknown Webhook'],
    [createDiscordWebhook, DISCORD, 401, '{"message": "Invalid Webhook Token", "code": 50027}', 'Discord answered 401: Invalid Webhook Token'],
    [createDiscordWebhook, DISCORD, 400, '', 'Discord answered 400: Something'],
  ]) {
    const s = service({ status, body });
    await assert.rejects(create({ url, ...s.options, retryMs: [1, 2] }).send(alert()), { message });
    assert.equal(s.calls.length, 1, message);
  }
});

// At a release many alerts can go out in one second, and both services then ask for a pause. No link may be lost to that.
test('an alert waits as long as the service asks for, and up to a minute in all', async () => {
  for (const [label, create, url] of both) {
    const busy = seconds => ({ status: 429, body: '{"message": "You are being rate limited."}', headers: seconds === null ? {} : { 'retry-after': String(seconds) } });
    const s = service(busy(2), busy(0.4), busy(null), {});
    await create({ url, ...s.options }).send(alert());
    assert.deepEqual([s.calls.length, s.naps], [4, [2000, 1000, 1000]], label);

    const long = service(busy(40), busy(30));
    await assert.rejects(create({ url, ...long.options }).send(alert()), { message: `${label} answered 429: You are being rate limited.` });
    assert.deepEqual([long.calls.length, long.naps], [2, [40_000]], label);

    const hurried = service(busy(1));
    await assert.rejects(create({ url, ...hurried.options, waitMaxS: 0 }).send(alert()), /answered 429/);
    assert.deepEqual([hurried.calls.length, hurried.naps], [1, []], `${label}: someone waits at the prompt for a test message`);
  }
});

// A service that takes one message a second, on a clock of the test's own. When many tables open at once, each alert that has to wait asks
// once more, and not all of them every second.
test('alerts that have to wait take turns, in the order they were sent', async () => {
  for (const [label, create, url] of both) {
    let [now, last, posts] = [0, -1000, 0];
    const [arrived, timers] = [[], []];
    const ch = create({ url, sleep: ms => new Promise(resolve => timers.push({ at: now + ms, resolve })), fetchImpl: async (_, init) => {
      posts++;
      const ok = now - last >= 1000;
      const { text, content } = JSON.parse(init.body);
      if (ok) [last] = [now, arrived.push((text ?? content).split('\n')[0])];
      return { status: ok ? 200 : 429, statusText: '', headers: new Headers({ 'retry-after': '1' }), text: async () => 'said' };
    } });
    const allOf = async names => {
      const done = Promise.all(names.map(name => ch.send(alert({ text: name })))).then(() => true);
      for (let i = 0; i < 100 && !await Promise.race([done, new Promise(resolve => setTimeout(resolve, 2))]); i++) {
        if (!timers.length) continue;
        now = Math.min(...timers.map(t => t.at));
        for (const due of timers.filter(t => t.at <= now)) timers.splice(timers.indexOf(due), 1)[0].resolve();
      }
      return done;
    };
    const tables = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'];
    await allOf(tables);
    assert.deepEqual([arrived, posts, now], [tables, 1 + 6 * 2, 6000], label);
    await allOf(['later']);
    assert.deepEqual([posts, now], [13 + 2, 7000], `${label}: with none waiting any more, it waits no longer than it has to`);
  }
});

test('no error holds the address', async () => {
  for (const [label, create, url] of both) {
    const secret = url.split('/').at(-1);
    for (const answer of [new TypeError(`fetch failed for ${url}`), new TypeError(`fetch failed for ${url.replace('/api/', '/api/v10/')}`),
      { status: 404, body: `no such place: ${url}` }, { status: 404, body: `no such place: /${secret}` }]) {
      const s = service(answer);
      const err = await create({ url, ...s.options, retryMs: [] }).send(alert()).then(() => null, e => e);
      assert.ok(err instanceof Error, label);
      assert.ok(!`${err.message} ${err.stack} ${err.cause ?? ''}`.includes(secret), `${label}: ${err.message}`);
    }
  }
});
