import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readAndRemember, peekRead, invalidateRead, setCacheOwner, clearReadCache, cachedRead } from './readCache.js';

// A fake sessionStorage, to prove snapshots are never written to it.
const store = new Map();
globalThis.window = { sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) } };

const rememberRead = (name, params, data) => readAndRemember(name, params, async () => data);
// A request the test answers later (to simulate a response arriving after logout / a write).
function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  setCacheOwner(null);
  store.clear();
});

test('a remembered answer is shown again for the same user and query only', async () => {
  setCacheOwner('user-a|EMPLOYEE');
  await rememberRead('leaves/me', null, { leaves: [1] });
  await rememberRead('employees', { page: 1 }, { data: ['p1'] });
  assert.deepEqual(peekRead('leaves/me', null), { leaves: [1] });
  assert.deepEqual(peekRead('employees', { page: 1 }), { data: ['p1'] });
  assert.equal(peekRead('employees', { page: 2 }), undefined);
});

test('another account (or signing out) never sees the previous one', async () => {
  setCacheOwner('user-a|EMPLOYEE');
  await rememberRead('leaves/me', null, { leaves: ['a'] });
  setCacheOwner('user-b|EMPLOYEE');
  assert.equal(peekRead('leaves/me', null), undefined);
  setCacheOwner('user-a|EMPLOYEE'); // back to A: memory was cleared, nothing restored
  assert.equal(peekRead('leaves/me', null), undefined);
  await rememberRead('leaves/me', null, { leaves: ['a2'] });
  setCacheOwner(null);
  assert.equal(peekRead('leaves/me', null), undefined);
  await rememberRead('leaves/me', null, { leaves: ['x'] }); // signed out: not stored
  setCacheOwner('user-a|EMPLOYEE');
  assert.equal(peekRead('leaves/me', null), undefined);
});

test('a write through the app drops the snapshot; clearReadCache drops all', async () => {
  setCacheOwner('user-a|ADMIN');
  await rememberRead('employees', { page: 1 }, { data: [1] });
  await rememberRead('employees', { page: 2 }, { data: [2] });
  await rememberRead('tasks/me', {}, [1]);
  invalidateRead('employees');
  assert.equal(peekRead('employees', { page: 1 }), undefined);
  assert.equal(peekRead('employees', { page: 2 }), undefined);
  assert.deepEqual(peekRead('tasks/me', {}), [1]);
  clearReadCache();
  assert.equal(peekRead('tasks/me', {}), undefined);
});

test('snapshots stay in memory only (personal data is never written to sessionStorage)', async () => {
  setCacheOwner('user-a|EMPLOYEE');
  await rememberRead('leaves/me', null, { secret: 'balances' });
  await cachedRead('holidays', null, async () => ['public list']); // the existing persisted cache still persists
  const saved = [...store.values()].join('');
  assert.ok(saved.includes('public list'));
  assert.ok(!saved.includes('balances'));
});

test('bounded: the oldest snapshots are dropped beyond 60', async () => {
  setCacheOwner('user-a|ADMIN');
  for (let i = 0; i < 70; i += 1) await rememberRead('employees', { page: i }, { i });
  assert.equal(peekRead('employees', { page: 0 }), undefined);
  assert.deepEqual(peekRead('employees', { page: 69 }), { i: 69 });
});

test('a response that arrives after sign-out or an account switch is not kept', async () => {
  setCacheOwner('user-a|EMPLOYEE');
  const slow = deferred();
  const pending = readAndRemember('leaves/me', null, () => slow.promise);
  setCacheOwner(null); // A signs out…
  setCacheOwner('user-b|EMPLOYEE'); // …and B signs in before A's request answers
  slow.resolve({ leaves: ['A private'] });
  await pending;
  assert.equal(peekRead('leaves/me', null), undefined);
});

test('signing out and back in as the same user also drops an old in-flight answer', async () => {
  setCacheOwner('user-a|EMPLOYEE');
  const slow = deferred();
  const pending = readAndRemember('tasks/me', {}, () => slow.promise);
  setCacheOwner(null);
  setCacheOwner('user-a|EMPLOYEE');
  slow.resolve(['old']);
  await pending;
  assert.equal(peekRead('tasks/me', {}), undefined);
});

test('a read that started before a write cannot put the old data back', async () => {
  setCacheOwner('user-a|EMPLOYEE');
  const slow = deferred();
  const pending = readAndRemember('leaves/me', null, () => slow.promise);
  invalidateRead('leaves/me'); // e.g. a leave was applied for meanwhile
  slow.resolve({ leaves: ['before the new request'] });
  await pending;
  assert.equal(peekRead('leaves/me', null), undefined);
  await rememberRead('leaves/me', null, { leaves: ['after'] }); // a read started after the write is kept
  assert.deepEqual(peekRead('leaves/me', null), { leaves: ['after'] });
});

test('the persisted reference cache follows the same rule', async () => {
  setCacheOwner('user-a|ADMIN');
  const slow = deferred();
  const pending = cachedRead('departments', null, () => slow.promise);
  invalidateRead('departments');
  slow.resolve(['old list']);
  assert.deepEqual(await pending, ['old list']); // the caller still gets its answer
  let fetched = 0;
  await cachedRead('departments', null, async () => {
    fetched += 1;
    return ['new list'];
  });
  assert.equal(fetched, 1); // the old answer was not cached

  const slow2 = deferred();
  const pending2 = cachedRead('holidays', null, () => slow2.promise);
  setCacheOwner('user-b|ADMIN');
  slow2.resolve(['A holidays']);
  await pending2;
  assert.ok(![...store.values()].join('').includes('A holidays'));
});

test('the caller always gets the server answer, cached or not', async () => {
  setCacheOwner(null);
  assert.deepEqual(await readAndRemember('tasks/me', {}, async () => [1]), [1]);
  assert.equal(peekRead('tasks/me', {}), undefined);
});
