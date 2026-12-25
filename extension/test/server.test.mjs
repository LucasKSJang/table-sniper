import '../../test/keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS } from '../server/tools.mjs';

// The extension's MCP server as Claude Desktop runs it: node server/index.mjs, speaking newline-delimited JSON-RPC over
// stdio. Its data folder is a temp folder whose token file points at a stub of the bot's dashboard on port 0.
const EXTENSION = fileURLToPath(new URL('..', import.meta.url));
const TOKEN = 'stub-token';
const { version } = JSON.parse(fs.readFileSync(path.join(EXTENSION, 'package.json'), 'utf8'));

// The stub answers /api/status, and holds an add open until the caller hangs up (held.open, then held.closed).
async function startStub() {
  const asked = [];
  const held = { open: false, closed: false };
  const stub = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    const known = req.headers['x-dashboard-token'] === TOKEN;
    if (known && req.method === 'POST' && req.url === '/api/restaurants') {
      held.open = true;
      res.on('close', () => { held.closed = true; });
      return;
    }
    const status = known && req.method === 'GET' && req.url === '/api/status';
    res.writeHead(status ? 200 : known ? 404 : 403, { 'content-type': 'application/json' });
    res.end(JSON.stringify(status ? [{ id: 'x', name: 'X', phase: 'idle' }] : { error: known ? 'not found' : 'bad token' }));
  });
  await new Promise(r => stub.listen(0, '127.0.0.1', r));
  return { asked, held, port: stub.address().port, close: () => new Promise(r => { stub.closeAllConnections(); stub.close(r); }) };
}

// Starts the server over a stub, runs fn({ call, notify, send, stub }), then stops both and removes the temp folder.
async function withServer(fn) {
  const stub = await startStub();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-extension-'));
  fs.writeFileSync(path.join(dataDir, 'dashboard-token.json'), JSON.stringify({ url: `http://127.0.0.1:${stub.port}`, token: TOKEN }));
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd: EXTENSION, env: { ...process.env, TS_DATA_DIR: dataDir } });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  const waiting = new Map();
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (line.trim()) {
        const message = JSON.parse(line);
        waiting.get(message.id)?.(message);
      }
    }
  });
  const send = message => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  let lastId = 0;
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++lastId;
    const timer = setTimeout(() => reject(new Error(`no answer to ${method}. ${stderr}`)), 5000);
    waiting.set(id, message => { clearTimeout(timer); resolve(message); });
    send({ id, method, params });
  });
  const notify = (method, params) => send({ method, ...(params ? { params } : {}) });
  try {
    await fn({ call, notify, send, stub });
  } finally {
    const exited = new Promise(r => child.once('exit', r));
    child.stdin.end();
    child.kill();
    await exited;
    await stub.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

async function until(cond, ms = 2000) {
  for (const end = Date.now() + ms; !cond();) {
    if (Date.now() > end) throw new Error('it never happened');
    await new Promise(r => setTimeout(r, 5));
  }
}

// The opening of a client that speaks the 2025-06-18 protocol, as older Claude Desktop builds do.
async function open(call, notify) {
  const answer = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-client', version: '0.0.0' } });
  notify('notifications/initialized');
  return answer.result;
}

test('an older client lists the nine tools, each with an object schema', async () => {
  await withServer(async ({ call, notify }) => {
    const opened = await open(call, notify);
    assert.equal(opened.protocolVersion, '2025-06-18');
    assert.deepEqual([opened.serverInfo.name, opened.serverInfo.version], ['table-sniper', version]);
    const { result } = await call('tools/list', {});
    assert.deepEqual(result.tools.map(t => t.name).sort(), TOOLS.map(t => t.name).sort());
    assert.equal(result.tools.length, 9);
    for (const tool of result.tools) assert.equal(tool.inputSchema.type, 'object', tool.name);
  });
});

// The opening of a client that speaks the 2026-07-28 protocol, as the SDK's serveStdio describes it: no initialize; each
// request names the revision and the client in its _meta, and server/discover asks which revisions the server speaks.
const CURRENT = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'test-client', version: '0.0.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
};

test('a current client discovers the server and lists the nine tools', async () => {
  await withServer(async ({ call }) => {
    const { result: found } = await call('server/discover', { _meta: CURRENT });
    assert.ok(found.supportedVersions.includes('2026-07-28'), found.supportedVersions.join(', '));
    assert.deepEqual(found._meta['io.modelcontextprotocol/serverInfo'], { name: 'table-sniper', version });
    const { result } = await call('tools/list', { _meta: CURRENT });
    assert.equal(result.resultType, 'complete');
    assert.deepEqual(result.tools.map(t => t.name).sort(), TOOLS.map(t => t.name).sort());
    assert.equal(result.tools.length, 9);
    for (const tool of result.tools) assert.equal(tool.inputSchema.type, 'object', tool.name);
  });
});

test('show_status answers with the bot\'s status', async () => {
  await withServer(async ({ call, notify }) => {
    await open(call, notify);
    const { result } = await call('tools/call', { name: 'show_status', arguments: {} });
    assert.ok(!result.isError, result.content?.[0]?.text);
    assert.match(result.content[0].text, /"X"/);
  });
});

test('a call with a missing argument comes back as a tool error', async () => {
  await withServer(async ({ call, notify, stub }) => {
    await open(call, notify);
    const { result } = await call('tools/call', { name: 'switch_restaurant', arguments: { id: 'x' } });
    assert.equal(result.isError, true);
    assert.deepEqual(stub.asked, []); // stopped before any call to the bot
  });
});

// Claude cancels the call, and the request to the bot closes, so the bot adds nothing.
test('a cancelled call ends its request to the bot', async () => {
  await withServer(async ({ call, notify, send, stub }) => {
    await open(call, notify);
    send({ id: 'add', method: 'tools/call', params: { name: 'add_restaurant', arguments: { link: 'https://resy.com/cities/new-york-ny/venues/marrowbys' } } });
    await until(() => stub.held.open);
    notify('notifications/cancelled', { requestId: 'add', reason: 'The person stopped the call.' });
    await until(() => stub.held.closed);
  });
});
