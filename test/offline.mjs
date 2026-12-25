// Loaded first (node --import) into a program of the bot that a test starts for real. Each request it makes is printed
// instead of sent, so the test sees where it would have gone, and no test run reaches a real Chrome, the live bot's
// included, or a real account. The clock runs 1000 times as fast, because main asks whether Chrome is up only after 5
// minutes without it.
import { chromium } from 'playwright-core';

const print = async url => {
  console.log(`request: ${url}`);
  throw new Error('offline');
};
chromium.connectOverCDP = print;
globalThis.fetch = print;

const { now } = Date;
const start = now();
Date.now = () => start + (now() - start) * 1000;
const later = setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => later(fn, ms / 1000, ...args);
