import test from 'node:test';
import assert from 'node:assert/strict';
import { fitWithin, photoFileProblem, PROFILE_PHOTO_MAX_EDGE } from './profilePhoto.js';

test('fitWithin scales the longest side down to the limit and keeps the ratio', () => {
  assert.deepEqual(fitWithin(4000, 3000), { width: PROFILE_PHOTO_MAX_EDGE, height: 768 });
  assert.deepEqual(fitWithin(3000, 4000), { width: 768, height: PROFILE_PHOTO_MAX_EDGE });
});

test('fitWithin never upscales small images', () => {
  assert.deepEqual(fitWithin(300, 200), { width: 300, height: 200 });
});

test('fitWithin refuses empty dimensions', () => {
  assert.equal(fitWithin(0, 100), null);
  assert.equal(fitWithin(NaN, 100), null);
});

test('photoFileProblem accepts JPG, PNG, WEBP and refuses other files', () => {
  assert.equal(photoFileProblem({ type: 'image/jpeg', size: 5_000_000 }), null); // big phone photos are fine: resized before upload
  assert.equal(photoFileProblem({ type: 'image/webp', size: 100 }), null);
  assert.match(photoFileProblem({ type: 'image/gif', size: 100 }), /JPG, PNG, or WEBP/);
  assert.match(photoFileProblem({ type: 'image/svg+xml', size: 100 }), /JPG, PNG, or WEBP/);
  assert.match(photoFileProblem({ type: 'image/jpeg', size: 30 * 1024 * 1024 }), /too large/);
  assert.match(photoFileProblem(null), /choose/);
});

test('isPrivatePhotoRef recognises only server-stored photo paths', async () => {
  const { isPrivatePhotoRef } = await import('./profilePhoto.js');
  assert.equal(isPrivatePhotoRef('/api/employees/6aabbaa30b288c0fd12d653e/photo?v=3'), true);
  assert.equal(isPrivatePhotoRef('/api/employees/6aabbaa30b288c0fd12d653e/photo'), true);
  assert.equal(isPrivatePhotoRef('/profiles/mishab.jpg'), false);
  assert.equal(isPrivatePhotoRef('https://res.cloudinary.com/x/image/upload/a.jpg'), false);
  assert.equal(isPrivatePhotoRef('/api/employees/../auth/me'), false);
  assert.equal(isPrivatePhotoRef(null), false);
});
