import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STATUS_TONE, LEGEND, toneFor, summaryItems } from './attendanceCalendarFormat.js';

test('status colours: present green, late amber, half day orange, absent red, leave blue, holiday purple, weekly off grey', () => {
  assert.match(toneFor('PRESENT'), /emerald/);
  assert.match(toneFor('LATE'), /amber/);
  assert.match(toneFor('HALF_DAY'), /orange/);
  assert.match(toneFor('ABSENT'), /red/);
  for (const s of ['SICK_LEAVE', 'CASUAL_LEAVE', 'LOP_LEAVE', 'OTHER_LEAVE']) assert.match(toneFor(s), /blue|sky|indigo/);
  assert.match(toneFor('HOLIDAY'), /purple/);
  assert.match(toneFor('WEEKLY_OFF'), /slate/);
});

test('main status colours are all different, and the legend uses the same classes', () => {
  const main = ['PRESENT', 'LATE', 'HALF_DAY', 'ABSENT', 'CASUAL_LEAVE', 'HOLIDAY', 'WEEKLY_OFF'].map(toneFor);
  assert.equal(new Set(main).size, main.length);
  for (const item of LEGEND) assert.ok(STATUS_TONE[item.status], item.status);
});

test('summary lists only working statuses that occurred, in reading order', () => {
  assert.deepEqual(summaryItems({ PRESENT: 18, ABSENT: 1, WEEKLY_OFF: 4, LATE: 0 }).map((i) => `${i.label} ${i.count}`), ['Present 18', 'Absent 1']);
});
