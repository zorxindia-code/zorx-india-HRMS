import test from 'node:test';
import assert from 'node:assert/strict';
import { startVisiblePolling } from './visiblePolling.js';

function fakeEnv(initial = 'visible') {
  let t = 0;
  const intervals = new Map();
  let nextId = 1;
  const listeners = new Set();
  const doc = {
    visibilityState: initial,
    addEventListener: (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn),
  };
  const timers = {
    setInterval: (fn, ms) => {
      const id = nextId++;
      intervals.set(id, { fn, ms, due: t + ms });
      return id;
    },
    clearInterval: (id) => intervals.delete(id),
  };
  const advance = (ms) => {
    const end = t + ms;
    for (;;) {
      const next = [...intervals.values()].sort((a, b) => a.due - b.due)[0];
      if (!next || next.due > end) break;
      t = next.due;
      next.due += next.ms;
      next.fn();
    }
    t = end;
  };
  const setVisibility = (v) => {
    doc.visibilityState = v;
    for (const fn of listeners) fn();
  };
  return { doc, timers, now: () => t, advance, setVisibility, intervals, listeners };
}

test('polls every interval while visible', () => {
  const env = fakeEnv();
  let calls = 0;
  startVisiblePolling(() => calls++, 60_000, env);
  env.advance(180_000);
  assert.equal(calls, 3);
});

test('no requests while hidden; one immediate refresh on return when a poll was missed', () => {
  const env = fakeEnv();
  let calls = 0;
  startVisiblePolling(() => calls++, 60_000, env);
  env.advance(30_000);
  env.setVisibility('hidden');
  env.advance(600_000); // 10 minutes in the background
  assert.equal(calls, 0);
  env.setVisibility('visible');
  assert.equal(calls, 1); // caught up at once
  env.advance(60_000);
  assert.equal(calls, 2); // then every minute again
});

test('a quick tab switch does not trigger an extra request', () => {
  const env = fakeEnv();
  let calls = 0;
  startVisiblePolling(() => calls++, 60_000, env);
  env.advance(10_000);
  env.setVisibility('hidden');
  env.advance(5_000);
  env.setVisibility('visible');
  assert.equal(calls, 0);
});

test('starting in a hidden tab waits for it to become visible; stop removes everything', () => {
  const env = fakeEnv('hidden');
  let calls = 0;
  const stop = startVisiblePolling(() => calls++, 60_000, env);
  env.advance(120_000);
  assert.equal(calls, 0);
  env.setVisibility('visible');
  assert.equal(calls, 1);
  stop();
  env.advance(300_000);
  assert.equal(calls, 1);
  assert.equal(env.intervals.size, 0);
  assert.equal(env.listeners.size, 0);
});
