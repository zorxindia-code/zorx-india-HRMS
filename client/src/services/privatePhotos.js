import { useEffect, useState } from 'react';
import { apiClient } from './apiClient.js';
import { onCacheReset } from './readCache.js';
import { getProfileImageUrl } from '../utils/formatters.js';
import { isPrivatePhotoRef } from '../utils/profilePhoto.js';

// Photos stored on the server are private: they are fetched with the signed-in session
// (Authorization header, never a token in the URL) and kept only in memory as object URLs,
// keyed by the versioned path, so each version downloads once. Cleared on logout and on
// account switch (readCache reset), and older versions of a photo are released.
const urls = new Map(); // ref -> object URL
const pending = new Map(); // ref -> Promise<object URL>
let generation = 0;

const baseOf = (ref) => ref.split('?')[0];

export function cachedPhotoUrl(ref) {
  return urls.get(ref);
}

export function loadPrivatePhoto(ref) {
  if (urls.has(ref)) return Promise.resolve(urls.get(ref));
  if (pending.has(ref)) return pending.get(ref);
  const gen = generation;
  const request = apiClient
    .get(ref.replace(/^\/api/, ''), { responseType: 'blob' })
    .then((res) => {
      if (gen !== generation) throw new Error('signed out');
      const url = URL.createObjectURL(res.data);
      for (const [other, otherUrl] of urls) {
        if (baseOf(other) === baseOf(ref)) {
          URL.revokeObjectURL(otherUrl);
          urls.delete(other);
        }
      }
      urls.set(ref, url);
      return url;
    })
    .finally(() => {
      if (pending.get(ref) === request) pending.delete(ref);
    });
  pending.set(ref, request);
  return request;
}

export function clearPrivatePhotos() {
  generation += 1;
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
  pending.clear();
}

onCacheReset(clearPrivatePhotos);

/**
 * The `src` to put on an <img> for a stored profile image: bundled and older URLs as
 * before; server-stored photos as an in-memory object URL ('' while loading or if missing,
 * so callers show initials). `failed` is true when a stored photo could not be loaded.
 */
export function usePhotoSrc(src) {
  const isPrivate = isPrivatePhotoRef(src);
  const [state, setState] = useState(() => ({ ref: src, url: (isPrivate && cachedPhotoUrl(src)) || '', failed: false }));

  useEffect(() => {
    if (!isPrivate) return undefined;
    let live = true;
    const hit = cachedPhotoUrl(src);
    if (hit) {
      setState({ ref: src, url: hit, failed: false });
      return undefined;
    }
    setState({ ref: src, url: '', failed: false });
    loadPrivatePhoto(src)
      .then((url) => live && setState({ ref: src, url, failed: false }))
      .catch(() => live && setState({ ref: src, url: '', failed: true }));
    return () => {
      live = false;
    };
  }, [src, isPrivate]);

  if (!isPrivate) return { url: getProfileImageUrl(src), failed: false };
  if (state.ref !== src) return { url: cachedPhotoUrl(src) || '', failed: false };
  return { url: state.url, failed: state.failed };
}
