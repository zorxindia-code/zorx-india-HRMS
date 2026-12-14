export const GET_RETRY_DELAY_MS = 1_500;
export const MAX_RETRY_AFTER_MS = 10_000;

/**
 * How long to wait before the one automatic retry of a read: the server's
 * Retry-After when it sent one (503 SERVER_BUSY / SERVER_STARTING, capped at 10 s),
 * otherwise 1.5 s — plus up to 1 s of random spread, so many open apps that failed
 * at the same moment do not all retry at the same moment.
 */
export function getRetryDelayMs(error, random = Math.random) {
  const header = Number(error?.response?.headers?.['retry-after']);
  const base = Number.isFinite(header) && header > 0 ? Math.min(header * 1000, MAX_RETRY_AFTER_MS) : GET_RETRY_DELAY_MS;
  return base + Math.floor(random() * 1000);
}
