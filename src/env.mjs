// The bot's settings. Every program of the bot reads them here: .env in the repo's folder, and over it the process
// environment. All of them are optional, and .env.example lists them.
// TS_ENV_FILE is for tests only: a file to read in place of .env, so that no test reads or writes the repo's own.
// Nothing of the bot is imported here, so any part of it can import this.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ROOT = path.resolve(import.meta.dirname, '..');

// True when this module is the program that was started. argv[1] is the path as typed, import.meta.url the real one, and the two
// differ when the folder is reached through a link.
export function ranAsProgram(moduleUrl, argv1) {
  if (!argv1) return false;
  try {
    return pathToFileURL(fs.realpathSync(argv1)).href === moduleUrl;
  } catch {
    return false;
  }
}

// KEY=value lines. One pair of quotes around a whole value is not part of it, as in other .env files. Kept, the quotes
// around a path made it the name of a folder inside the repo.
export function loadEnv(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#') || !t.includes('=')) continue;
    out[t.slice(0, t.indexOf('=')).trim()] = t.slice(t.indexOf('=') + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

export function loadSettings(root = ROOT) {
  return { ...loadEnv(process.env.TS_ENV_FILE ?? path.join(root, '.env')), ...process.env };
}

// A folder named in a setting. No shell reads .env, so ~ becomes the home folder here, alone or before a / or a \ (as
// Windows writes it), and a relative path starts from the repo's folder, not from the one the bot was started in.
export function resolveSetting(value, root = ROOT) {
  return path.resolve(root, /^~([\\/]|$)/.test(value) ? path.join(os.homedir(), value.slice(2)) : value);
}

// A setting the bot cannot use. Its message is a sentence for the person who wrote the setting, and all there is to say.
export class BadSetting extends Error {}

const USUAL_PORTS = { TS_DASHBOARD_PORT: 8686, TS_CDP_PORT: 9286 };
const numberIn = (env, key) => Number(env[key] || USUAL_PORTS[key]);

function portOf(env, key) {
  const port = numberIn(env, key);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new BadSetting(`${key} must be a port number from 1024 to 65535`);
  return port;
}

// The port of the dashboard on this computer.
export const dashboardPort = env => portOf(env, 'TS_DASHBOARD_PORT');

// The DevTools port of the bot's own Chrome. It cannot be the dashboard's too: Chrome starts first and would take it, and the bot
// would then say that it is already running. A dashboard's port that is no port at all is dashboardPort's to refuse.
export function cdpPort(env) {
  const port = portOf(env, 'TS_CDP_PORT');
  if (port === numberIn(env, 'TS_DASHBOARD_PORT')) {
    throw new BadSetting(`TS_DASHBOARD_PORT and TS_CDP_PORT must be different, and both are ${port}`);
  }
  return port;
}

// Refuses a TS_DATA_DIR in which the bot cannot keep its files: a file is in its path, its disk is not connected, or this user may
// not write there. Without the setting it asks nothing, because trouble with the bot's own folder is no setting's fault.
export function checkDataDir(env) {
  if (!env.TS_DATA_DIR) return;
  const dir = resolveSetting(env.TS_DATA_DIR);
  try {
    fs.mkdirSync(path.join(dir, 'shots'), { recursive: true }); // what the store does next (createStore)
    fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK);
  } catch {
    throw new BadSetting(`TS_DATA_DIR names ${dir}, and the bot cannot keep its files there`);
  }
}

// Whether the bot could keep its files in a folder, found out without making anything, for the setup: what is not there yet counts by
// the nearest folder above it.
export function canKeepFiles(dir) {
  const there = file => { try { return fs.lstatSync(file); } catch { return null; } }; // of a link, the link itself
  const shots = path.join(dir, 'shots');
  let nearest = shots;
  while (!there(nearest)) {
    const above = path.dirname(nearest);
    if (above === nearest) return false; // a drive that is not connected
    nearest = above;
  }
  try {
    if (!fs.statSync(nearest).isDirectory()) return false;
    fs.accessSync(nearest === shots ? dir : nearest, fs.constants.W_OK | fs.constants.X_OK);
    return true;
  } catch {
    return false; // no right to write there, or a link that leads nowhere
  }
}

// The sentence the bot stops with when it cannot use a setting (main.mjs asks in this order), or null.
export function settingProblem(env) {
  try {
    checkDataDir(env);
    dashboardPort(env);
    cdpPort(env);
    return null;
  } catch (err) {
    return err.message;
  }
}

// That Chrome's profile folder, where the user's Resy and DoorDash logins live.
export function chromeProfile(env, root = ROOT) {
  return resolveSetting(env.TS_CHROME_PROFILE || 'chrome-profile', root);
}
