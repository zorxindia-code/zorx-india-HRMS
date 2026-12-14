import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rememberRead, peekRead, invalidateRead, setCacheOwner, clearReadCache, cachedRead } from './readCache.js';

// A fake sessionStorage, to prove snapshots are never written to it.
const store = new Map();
globalThis.window = { sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) } };

beforeEach(() => {
  setCacheOwner(null);
  store.clear();
});

test('a remembered answer is shown again for the same user and query only', () => {
  setCacheOwner('user-a|EMPLOYEE');
  rememberRead('leaves/me', null, { leaves: [1] });
  rememberRead('employees', { page: 1 }, { data: ['p1'] });
  assert.deepEqual(peekRead('leaves/me', null), { leaves: [1] });
  assert.deepEqual(peekRead('employees', { page: 1 }), { data: ['p1'] });
  assert.equal(peekRead('employees', { page: 2 }), undefined);
});

test('another account (or signing out) never sees the previous one', () => {
  setCacheOwner('user-a|EMPLOYEE');
  rememberRead('leaves/me', null, { leaves: ['a'] });
  setCacheOwner('user-b|EMPLOYEE');
  assert.equal(peekRead('leaves/me', null), undefined);
  setCacheOwner('user-a|EMPLOYEE'); // back to A: memory was cleared, nothing restored
  assert.equal(peekRead('leaves/me', null), undefined);
  rememberRead('leaves/me', null, { leaves: ['a2'] });
  setCacheOwner(null);
  assert.equal(peekRead('leaves/me', null), undefined);
  rememberRead('leaves/me', null, { leaves: ['x'] }); // signed out: not stored
  setCacheOwner('user-a|EMPLOYEE');
  assert.equal(peekRead('leaves/me', null), undefined);
});

test('a write through the app drops the snapshot; clearReadCache drops all', () => {
  setCacheOwner('user-a|ADMIN');
  rememberRead('employees', { page: 1 }, { data: [1] });
  rememberRead('employees', { page: 2 }, { data: [2] });
  rememberRead('tasks/me', {}, [1]);
  invalidateRead('employees');
  assert.equal(peekRead('employees', { page: 1 }), undefined);
  assert.equal(peekRead('employees', { page: 2 }), undefined);
  assert.deepEqual(peekRead('tasks/me', {}), [1]);
  clearReadCache();
  assert.equal(peekRead('tasks/me', {}), undefined);
});

test('snapshots stay in memory only (personal data is never written to sessionStorage)', async () => {
  setCacheOwner('user-a|EMPLOYEE');
  rememberRead('leaves/me', null, { secret: 'balances' });
  await cachedRead('holidays', null, async () => ['public list']); // the existing persisted cache still persists
  const saved = [...store.values()].join('');
  assert.ok(saved.includes('public list'));
  assert.ok(!saved.includes('balances'));
});

test('bounded: the oldest snapshots are dropped beyond 60', () => {
  setCacheOwner('user-a|ADMIN');
  for (let i = 0; i < 70; i += 1) rememberRead('employees', { page: i }, { i });
  assert.equal(peekRead('employees', { page: 0 }), undefined);
  assert.deepEqual(peekRead('employees', { page: 69 }), { i: 69 });
});
