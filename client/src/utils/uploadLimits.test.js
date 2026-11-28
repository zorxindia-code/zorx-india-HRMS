import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_DOCUMENT_BYTES, MAX_DOCUMENT_LABEL, MAX_PROFILE_PHOTO_BYTES, PROFILE_PICTURE_TYPES, TOO_LARGE_MESSAGE } from './uploadLimits.js';

// Must match server/src/services/fileStorageService.js (MAX_DOCUMENT_BYTES, profile 2 MB).
test('document and payslip uploads are limited to 4 MB — below the 4.5 MB Vercel request limit', () => {
  assert.equal(MAX_DOCUMENT_BYTES, 4 * 1024 * 1024);
  assert.ok(MAX_DOCUMENT_BYTES < 4_500_000);
  assert.equal(MAX_DOCUMENT_LABEL, '4MB');
});

test('profile pictures stay at 2 MB, JPG/PNG/WEBP', () => {
  assert.equal(MAX_PROFILE_PHOTO_BYTES, 2 * 1024 * 1024);
  assert.deepEqual(PROFILE_PICTURE_TYPES, ['image/jpeg', 'image/png', 'image/webp']);
});

test('a refused-as-too-large upload explains the limit', () => {
  assert.match(TOO_LARGE_MESSAGE, /4MB/);
});
