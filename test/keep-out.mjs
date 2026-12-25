// Keeps the tests out of this checkout's own data folder and .env. A checkout can be the one a person's bot runs from, and
// a bot that misses its settings falls back on exactly these two: a test's fake bot would write over the real list, state
// and token, or read the real ones. Here, opening either fails instead, and so does the folder the Claude Desktop
// extension falls back on.
// npm test loads this into every test file. A test file that starts a program, or that reads the settings itself, also
// imports it, so it holds when that file is run alone. Every program started from there gets it too (NODE_OPTIONS), with
// an empty TS_ENV_FILE, so a program finds no settings in a file but those its test puts there.
// It also takes away the temporary folders of a test file when that file ends.
import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLOSED = [path.join(ROOT, 'data'), path.join(ROOT, '.env'), path.join(os.homedir(), 'table-sniper', 'data')];
const TAKES_TWO_PATHS = /^(rename|copyFile|cp|link|symlink)/;

// The temporary folders that a test file made go when its process ends, whether its tests passed or not: a run would leave some 700
// of them otherwise. They are those that mkdtemp gave to this very process, and nothing else. Of a link in one only the link goes. A
// program that a test starts has to clear away its own, and this leaves them, so that a test can see when it does not.
const isTestFile = /\.test\.mjs$/.test(process.argv[1] ?? '');
const made = [];
const note = dir => made.push(path.resolve(dir)); // whole, since the process may work in another folder by then
const { rmSync } = fs;
process.on('exit', () => {
  for (const dir of made) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    } catch { /* something still uses it, so it stays */ }
  }
});

function check(target) {
  if (typeof target !== 'string' && !Buffer.isBuffer(target) && !(target instanceof URL)) return; // the number of an open file
  const file = path.resolve(target instanceof URL ? fileURLToPath(target) : String(target));
  if (CLOSED.some(closed => file === closed || file.startsWith(closed + path.sep))) throw new Error(`a test must not open ${file}`);
}

for (const api of [fs, promises]) {
  for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(api))) {
    if (typeof value !== 'function') continue;
    api[name] = new Proxy(value, {
      apply(fn, self, args) {
        check(args[0]);
        if (TAKES_TWO_PATHS.test(name)) check(args[1]);
        const result = Reflect.apply(fn, self, args);
        if (isTestFile && name === 'mkdtempSync') note(result);
        if (isTestFile && name === 'mkdtemp' && api === promises) result.then(note, () => {});
        return result;
      },
    });
  }
}
syncBuiltinESMExports(); // for import { readFile } from 'node:fs/promises' and the like

if (!process.env.NODE_OPTIONS?.includes(import.meta.url)) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --import=${import.meta.url}`.trim();
}
if (process.env.TS_ENV_FILE === undefined) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-env-'));
  note(dir);
  process.env.TS_ENV_FILE = path.join(dir, '.env');
  fs.writeFileSync(process.env.TS_ENV_FILE, '');
}
