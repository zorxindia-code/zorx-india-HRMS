// Work that deliberately continues after the response has been sent (e.g. the
// forgot-password email, which must not delay or shape the reply).
//
// On Render the Node process keeps running, so the promise simply completes. On
// Vercel (Fluid compute) an instance may be suspended once the response is sent,
// so the promise is registered with waitUntil(), which keeps the function alive
// until it settles (bounded by the function's max duration). Outside a Vercel
// request waitUntil() is a no-op, so this is safe everywhere.
import { waitUntil } from '@vercel/functions';

/**
 * Runs `task` (a promise or a function returning one) after the response without
 * ever throwing into the request; failures are logged with `label`.
 * Returns the settled promise (useful in tests).
 */
export function runAfterResponse(task, label = 'background task') {
  const promise = Promise.resolve()
    .then(() => (typeof task === 'function' ? task() : task))
    .catch((err) => {
      console.error(`[${label}] failed:`, err?.message || err);
    });
  try {
    waitUntil(promise);
  } catch {
    // waitUntil unavailable — the promise still runs to completion where the process lives on.
  }
  return promise;
}
