// npm run demo: the real dashboard on invented data, for screenshots. It starts no Chrome and sends nothing. Another port than
// 8690: npm run demo 8691, or TS_DEMO_PORT.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/store.mjs';
import { createDashboard } from '../src/dashboard/server.mjs';
import { seedDemo, demoFleet } from '../src/dashboard/demo.mjs';

const [typed, set] = [process.argv[2], process.env.TS_DEMO_PORT];
const asked = Number(typed || set || 8690);
if (!Number.isInteger(asked) || asked < 1024 || asked > 65535) {
  console.error(`The demo needs a port number from 1024 to 65535, for example npm run demo 8691, but ${typed ? `you typed ${typed}` : `TS_DEMO_PORT is ${set}`}.`);
  process.exit(1);
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-demo-'));
seedDemo(dir, new Date());
const store = createStore(dir);
const dashboard = createDashboard({ store, fleet: demoFleet(store), port: asked, channels: ['telegram'] });
const cleanUp = () => fs.rmSync(dir, { recursive: true, force: true });
let port;
try {
  port = await dashboard.listen();
} catch (err) {
  cleanUp();
  if (err.code !== 'EADDRINUSE') throw err;
  console.error(`Port ${asked} is in use, perhaps by another demo. Close that one, or type npm run demo ${asked + 1} to use another port.`);
  process.exit(1);
}
console.log(`Demo dashboard (invented data): http://127.0.0.1:${port}`);
const stop = () => dashboard.close().then(() => { cleanUp(); process.exit(0); });
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
