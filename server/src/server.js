import { createApp } from './app.js';
import { connectDB, ensureCollections } from './config/db.js';
import { env } from './config/env.js';
import { logRuntimeConfig } from './config/startupLog.js';
import { migrateContentCalendarClients } from './seed/migrateContentCalendarClients.js';

// Long-running Node server (Render, local development). Vercel does not use this
// file — it runs index.js → src/serverless.js (same app, connection per instance).
async function main() {
  // Cold start (Render Free wakes the instance on the first request): open the port
  // at once and connect to MongoDB in parallel. API requests wait for the database
  // (createApp's dbReady gate); /health and /api/version answer immediately.
  const dbReady = connectDB();
  dbReady
    .then(() =>
      // Housekeeping, off the request path.
      Promise.all([
        ensureCollections(),
        migrateContentCalendarClients().catch((err) => console.error('[server] Migration warning:', err)),
      ])
    )
    .catch((err) => {
      console.error('[server] Failed to connect to MongoDB:', err);
      process.exit(1);
    });
  const app = createApp({ dbReady });
  app.listen(env.port, '0.0.0.0', () => {
    console.log(`[server] ZORX INDIA API listening on port ${env.port} (${env.nodeEnv})`);
    logRuntimeConfig();
  });
}

main().catch((err) => {
  console.error('[server] Failed to start:', err);
  process.exit(1);
});
