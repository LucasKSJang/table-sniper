// The restaurants the tests start from. Where each one is on Resy or DoorDash is public. What is wanted there, for how many
// and with which switches is invented, and a test that needs one switched on, out of test mode or for more people says so.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SCHEDULE } from '../src/schedule.mjs';

export const EIGHTYSIX = {
  id: 'eightysix', name: 'The Eighty Six', enabled: true, testMode: true,
  platform: 'doordash', doordash: { slug: 'theeightysix', storeId: 'a0b42bce-c259-483a-bf70-1729bbc3d5e4' },
  partySize: 2, daysAhead: 14, preferredTime: '19:00', wants: [], rules: [], schedule: structuredClone(DEFAULT_SCHEDULE),
};

export const PRESETS = {
  carbone: {
    id: 'carbone', name: 'Carbone', enabled: false, testMode: true,
    platform: 'resy', resy: { venueId: 6194, slug: 'carbone', location: 'new-york-ny' },
    partySize: 2, daysAhead: 31, preferredTime: '19:00',
    wants: [{ days: ['wed', 'thu'], timeFrom: '18:00', timeTo: '19:30' }],
    rules: [],
    schedule: {
      fastWindows: [{ start: '09:58', end: '10:05' }, { start: '11:50', end: '12:02' }],
      fastOffsetsDays: [],
      fastIntervalSec: { min: 12, max: 15 },
      slow: { from: '07:00', to: '01:00', everyMin: 1 },
    },
  },
  oresh: {
    id: 'oresh', name: "Or'esh", enabled: false, testMode: true,
    platform: 'doordash', doordash: { slug: '450wbroadway', storeId: '0128c310-5d6e-4cac-95a2-291a356f7dca' },
    partySize: 2, daysAhead: 7, preferredTime: '19:00', wants: [], rules: [],
    schedule: {
      fastWindows: [{ start: '09:58', end: '10:10' }],
      fastOffsetsDays: [7],
      fastIntervalSec: { min: 25, max: 30 },
      slow: { from: '07:00', to: '01:00', everyMin: 1 },
    },
  },
};

export const baseRules = () => ({ version: 2, pauses: [], restaurants: [structuredClone(EIGHTYSIX)] });

// A fresh temp folder that already holds a rules.json (one restaurant, The Eighty Six, unless told otherwise).
export function seededDir(prefix = 'ts-test-', rules = baseRules()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify(rules, null, 2));
  return dir;
}
