import { initials, getProfileImageUrl } from './formatters.js';

/**
 * What an employee avatar shows: the photo, or — when there is none, or it failed
 * to load (a broken or deleted image, e.g. a legacy picture from the old server's
 * disk) — clean initials. Used by every place a profile picture appears.
 */
export function avatarView(src, { failed = false, firstName = '', lastName = '' } = {}) {
  const url = getProfileImageUrl(typeof src === 'string' ? src.trim() : '');
  if (url && !failed) return { type: 'image', url };
  return { type: 'initials', text: initials(firstName || '', lastName || '') || 'U' };
}
