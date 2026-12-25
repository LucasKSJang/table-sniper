import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = new URL('../scripts/resy-rehearse.mjs', import.meta.url);

// The rehearsal opens one booking window and must never be able to book.
test('the rehearsal script can never press Reserve Now', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  assert.match(src, /const \{ confirm: _never, \.\.\.safe \} = createResyAdapter/);
  assert.doesNotMatch(src, /\.confirm\(|browser\.close\(/);
  assert.match(src, /process\.exit\(0\)/);
});

// It opens tabs and a booking window, so it must be on the Chrome of the settings and no other. offline.mjs prints where it
// would connect and stops it there.
test('the rehearsal connects to TS_CDP_PORT from the env file', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-rehearse-')), '.env');
  fs.writeFileSync(file, 'TS_CDP_PORT=9399\n');
  const run = spawnSync(process.execPath, ['--import', new URL('./offline.mjs', import.meta.url).href, fileURLToPath(SCRIPT), 'lilia', '1', '2026-12-30', '2'],
    { env: { ...process.env, TS_ENV_FILE: file, TS_CDP_PORT: undefined }, encoding: 'utf8' });
  assert.equal(run.stdout, 'request: http://127.0.0.1:9399\n', run.stderr);
});
