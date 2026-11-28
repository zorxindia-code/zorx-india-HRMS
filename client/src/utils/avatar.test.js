import test from 'node:test';
import assert from 'node:assert/strict';
import { avatarView } from './avatar.js';

test('a working picture is shown', () => {
  assert.deepEqual(avatarView('https://res.cloudinary.com/zorx/image/upload/v1/zorx_hrms/profile-pictures/a.webp'), { type: 'image', url: 'https://res.cloudinary.com/zorx/image/upload/v1/zorx_hrms/profile-pictures/a.webp' });
});

test('a picture that failed to load (broken legacy URL) falls back to initials', () => {
  const legacy = 'https://api.zorxindia.online/uploads/profile-pictures/lost.png';
  assert.deepEqual(avatarView(legacy, { failed: true, firstName: 'Nahida', lastName: 'K' }), { type: 'initials', text: 'NK' });
});

test('no picture, empty or blank values show initials; no names at all still shows something', () => {
  for (const src of [undefined, null, '', '   ']) assert.deepEqual(avatarView(src, { firstName: 'mohammed', lastName: 'ihsan' }), { type: 'initials', text: 'MI' });
  assert.deepEqual(avatarView(null, {}), { type: 'initials', text: 'U' });
  assert.deepEqual(avatarView(null, { firstName: 'Mishab' }), { type: 'initials', text: 'M' });
});
