import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  seasonFor,
  dateKeyIn,
  currentSeason,
  timeZoneForUser,
  newYearInstant,
  msUntilNextMidnight,
  midnightIn,
  countdownParts,
  isLowPowerDevice,
} from './seasonalSchedule.js';

test('date boundaries: 15 Dec none, 16–30 Christmas, 31 Eve, 1 Jan New Year, 2 Jan restored', () => {
  assert.equal(seasonFor('2026-12-15'), null);
  assert.equal(seasonFor('2026-12-16'), 'christmas');
  assert.equal(seasonFor('2026-12-25'), 'christmas');
  assert.equal(seasonFor('2026-12-30'), 'christmas');
  assert.equal(seasonFor('2026-12-31'), 'newYearsEve');
  assert.equal(seasonFor('2027-01-01'), 'newYear');
  assert.equal(seasonFor('2027-01-02'), null);
  assert.equal(seasonFor('2027-12-25'), null); // never again next year
  assert.equal(seasonFor(undefined), null);
});

test('India and Dubai midnights switch at their own local time', () => {
  // 31 Dec 2026 18:45 UTC = 1 Jan 00:15 IST, but still 31 Dec 22:45 in Dubai.
  const t = new Date(Date.UTC(2026, 11, 31, 18, 45));
  assert.equal(currentSeason('Asia/Kolkata', t, null), 'newYear');
  assert.equal(currentSeason('Asia/Dubai', t, null), 'newYearsEve');
  // 1 Jan 19:59 UTC = 2 Jan 01:29 IST (restored) but 1 Jan 23:59 Dubai; 20:00 UTC = 2 Jan 00:00 Dubai.
  const u = new Date(Date.UTC(2027, 0, 1, 19, 59));
  assert.equal(currentSeason('Asia/Kolkata', u, null), null);
  assert.equal(currentSeason('Asia/Dubai', u, null), 'newYear');
  assert.equal(currentSeason('Asia/Dubai', new Date(Date.UTC(2027, 0, 1, 20, 0)), null), null);
});

test('one second either side of India midnight on 15/16 Dec', () => {
  const m = midnightIn('Asia/Kolkata', '2026-12-16');
  assert.equal(new Date(m).toISOString(), '2026-12-15T18:30:00.000Z');
  assert.equal(currentSeason('Asia/Kolkata', new Date(m - 1000), null), null);
  assert.equal(currentSeason('Asia/Kolkata', new Date(m), null), 'christmas');
});

test('countdown target is local midnight of 1 Jan 2027', () => {
  assert.equal(new Date(newYearInstant('Asia/Kolkata')).toISOString(), '2026-12-31T18:30:00.000Z');
  assert.equal(new Date(newYearInstant('Asia/Dubai')).toISOString(), '2026-12-31T20:00:00.000Z');
  const target = newYearInstant('Asia/Kolkata');
  assert.deepEqual(countdownParts(target, target - (3600 + 62) * 1000), { done: false, hours: 1, minutes: 1, seconds: 2 });
  assert.equal(countdownParts(target, target + 5000).done, true);
});

test('next-midnight timer lands exactly on the local day change', () => {
  const t = new Date(Date.UTC(2026, 11, 30, 18, 0)); // 23:30 IST, 22:00 Dubai
  assert.equal(msUntilNextMidnight('Asia/Kolkata', t), 30 * 60000);
  assert.equal(msUntilNextMidnight('Asia/Dubai', t), 2 * 3600000);
  assert.equal(dateKeyIn('Asia/Kolkata', new Date(t.getTime() + 30 * 60000)), '2026-12-31');
});

test('time zone by employee id: UAE office → Dubai; admins, others, signed out → India', () => {
  assert.equal(timeZoneForUser({ employee: { _id: '6adf17303c9ddd5f303eef7a' } }), 'Asia/Dubai');
  assert.equal(timeZoneForUser({ employee: { _id: '6b20078451cae0be11eaf4ac' } }), 'Asia/Dubai');
  assert.equal(timeZoneForUser({ employee: { _id: 'aaaaaaaaaaaaaaaaaaaaaaaa' } }), 'Asia/Kolkata');
  assert.equal(timeZoneForUser({ role: 'SUPER_ADMIN' }), 'Asia/Kolkata');
  assert.equal(timeZoneForUser(null), 'Asia/Kolkata');
});

test('preview override wins only when given', () => {
  assert.equal(currentSeason('Asia/Kolkata', new Date(Date.UTC(2026, 5, 1)), { season: 'christmas' }), 'christmas');
  assert.equal(currentSeason('Asia/Kolkata', new Date(Date.UTC(2026, 11, 20)), { season: null }), null);
});

test('low-power detection', () => {
  assert.equal(isLowPowerDevice({ hardwareConcurrency: 8, deviceMemory: 8 }), false);
  assert.equal(isLowPowerDevice({ hardwareConcurrency: 2 }), true);
  assert.equal(isLowPowerDevice({ deviceMemory: 1 }), true);
  assert.equal(isLowPowerDevice({ connection: { saveData: true } }), true);
});
