import { env } from '../config/env.js';

export function notFoundHandler(req, res, next) {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

export function errorHandler(err, req, res, next) {
  const isApiError = err.isApiError === true;
  // CastError: a malformed id in the URL (e.g. /documents/not-an-id/download) — the
  // client's mistake, not a server failure, so 400 instead of a logged 500.
  const isCastError = err.name === 'CastError';
  const statusCode = isApiError ? err.statusCode : err.name === 'ValidationError' || isCastError ? 400 : 500;

  if (!isApiError && !isCastError && env.nodeEnv !== 'test') {
    console.error('[error]', err);
  }

  const message = isCastError ? 'The requested item could not be found (invalid id).' : statusCode === 500 && !isApiError ? 'Something went wrong. Please try again.' : err.message;

  res.status(statusCode).json({
    success: false,
    message,
    ...(isApiError && err.code ? { code: err.code } : {}),
    ...(isApiError && err.details ? { details: err.details } : {}),
  });
}
