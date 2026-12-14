import test from 'node:test';
import assert from 'node:assert/strict';
import { getRetryDelayMs } from './retryDelay.js';

const withRetryAfter = (value) => ({ response: { status: 503, headers: { 'retry-after': value } } });

test('no Retry-After (network error, 502/504): 1.5 s plus up to 1 s of spread', () => {
  assert.equal(getRetryDelayMs({}, () => 0), 1500);
  assert.equal(getRetryDelayMs({ response: { status: 502, headers: {} } }, () => 0.999), 2499);
});

test("the server's Retry-After is honoured (seconds) with spread added", () => {
  assert.equal(getRetryDelayMs(withRetryAfter('4'), () => 0), 4000);
  assert.equal(getRetryDelayMs(withRetryAfter('5'), () => 0.5), 5500);
});

test('Retry-After is capped at 10 s; nonsense falls back to 1.5 s', () => {
  assert.equal(getRetryDelayMs(withRetryAfter('3600'), () => 0), 10000);
  assert.equal(getRetryDelayMs(withRetryAfter('soon'), () => 0), 1500);
  assert.equal(getRetryDelayMs(withRetryAfter('-2'), () => 0), 1500);
});
