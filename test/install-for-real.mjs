// The line of the README the way a person runs it: on a computer without Node and Git, with the Node of nodejs.org and the packages of
// npm. Then the line comes a second time, which is how the bot is updated. Only the script and the bot are those of the last commit here,
// which a small server hands out. What can go wrong on the way is in test/install.test.mjs, with stand-ins.
//
//   node test/install-for-real.mjs
//
// It downloads some 40 MB, so npm test leaves it out, and GitHub runs it after the tests (.github/workflows/test.yml). Everything it makes
// is in a temporary folder, the app too. Of this checkout it reads only the scripts, the README and what is committed, so it goes without
// keep-out.mjs. TS_INSTALL_NODE can name another place for Node, as it can for the installers.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const WINDOWS = process.platform === 'win32';
const ROOT = path.resolve(import.meta.dirname, '..');
const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-real-')));
const home = path.join(temp, 'Jane Doe');
const apps = path.join(temp, 'apps');
const folder = path.join(home, 'table-sniper');
for (const dir of [home, apps]) fs.mkdirSync(dir);

const sent = []; // the test messages: the server is the one of ntfy as well
const server = http.createServer((req, res) => {
  if (/^\/install\.(sh|ps1)$/.test(req.url)) return res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(fs.readFileSync(path.join(ROOT, req.url)));
  if (req.url === '/code') {
    return res.end(execFileSync('git', ['-c', 'core.autocrlf=false', 'archive', `--format=${WINDOWS ? 'zip' : 'tar.gz'}`, '--prefix=table-sniper-main/', 'HEAD'],
      { cwd: ROOT, maxBuffer: 1 << 28 }));
  }
  sent.push(req.url);
  res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
});
await once(server.listen(0, '127.0.0.1'), 'listening');
const base = `http://127.0.0.1:${server.address().port}`;

const system = path.join(process.env.SystemRoot ?? '', 'System32');
const env = {
  ...(WINDOWS && process.env), HOME: home, USERPROFILE: home, TMPDIR: temp, NODE_OPTIONS: '',
  PATH: WINDOWS ? [system, path.join(system, 'WindowsPowerShell', 'v1.0')].join(';') : '/usr/bin:/bin:/usr/sbin:/sbin',
  TS_APPS_DIR: apps, TS_INSTALL_CODE: `${base}/code`, NTFY_SERVER: base, ...(process.env.TS_INSTALL_NODE && { TS_INSTALL_NODE: process.env.TS_INSTALL_NODE }),
};
const line = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').split('\n').find(text => text.startsWith(WINDOWS ? 'powershell -c ' : '/bin/bash -c '))
  .replace('https://raw.githubusercontent.com/LucasKSJang/table-sniper/main', base).replace('powershell', 'powershell -InputFormat None'); // or it takes the answers

async function paste(answers) {
  const child = WINDOWS ? spawn(process.env.ComSpec, ['/d', '/s', '/c', `"${line}"`], { cwd: home, env, windowsVerbatimArguments: true })
    : spawn('/bin/zsh', ['-fc', line], { cwd: home, env });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { said += text; process.stdout.write(text); });
  child.stdin.end(answers.map(answer => `${answer}\n`).join(''));
  const [code] = await once(child, 'close');
  assert.equal(code, 0);
  return said;
}
const read = name => fs.readFileSync(path.join(folder, name), 'utf8');

// New York, two restaurants for 2 and for 2 or 4, ntfy instead of Telegram, the test message has arrived, and yes, write it all.
assert.match(await paste(['America/New_York', '1,7', '', '2,4', 'o', '3', '', '', 'yes', 'yes']), /Everything is written/);
assert.equal(JSON.parse(read('data/rules.json')).restaurants.filter(x => x.enabled).length, 2);
assert.match(read('.env'), /^NTFY_TOPIC=.+/m);
assert.equal(sent.length, 1);
assert.deepEqual(fs.readdirSync(apps), [WINDOWS ? 'Table Sniper.lnk' : 'Table Sniper.app']);
assert.match(execFileSync(path.join(folder, '.node', WINDOWS ? 'node.exe' : 'bin/node'), ['-p', 'process.version'], { encoding: 'utf8' }), /^v24\./);

const hers = ['data/rules.json', '.env'].map(read);
assert.match(await paste(['']), /table-sniper is up to date/);
assert.deepEqual(['data/rules.json', '.env'].map(read), hers);
assert.deepEqual(fs.readdirSync(home).filter(name => name !== 'AppData'), ['table-sniper']); // PowerShell makes an AppData for itself

server.close();
fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log('\nThe line works, the first time and the second.');
