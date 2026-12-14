// Local performance lab that reproduces the production shape on one machine:
//   browser ──(PERF_API_RTT_MS, default 250: India ↔ Render US)── Express app
//   Express app ──(PERF_DB_RTT_MS, default 200: Render US ↔ Atlas Mumbai)── MongoDB
// The app is the real production app (src/app.js, Render mode). MongoDB is a
// throwaway in-memory server filled with SYNTHETIC data shaped like production
// (19 accounts, ~2 months of attendance). Nothing here touches a real database.
//
//   node scripts/perf/perfServer.js            → API on :5077
//   GET  /__perf/log   → per-request stats since the last call (and resets them):
//        ms, database commands, sequential database round trips ("waves"), bytes
import net from 'node:net';
import { AsyncLocalStorage } from 'node:async_hooks';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

const API_RTT = Number(process.env.PERF_API_RTT_MS ?? 250);
const DB_RTT = Number(process.env.PERF_DB_RTT_MS ?? 200);
const PORT = Number(process.env.PERF_PORT ?? 5077);

/** TCP proxy that delays every chunk by half the round-trip time in each direction (order preserved). */
function latencyProxy(targetPort, rttMs) {
  const oneWay = rttMs / 2;
  const server = net.createServer((client) => {
    const upstream = net.connect(targetPort, '127.0.0.1');
    const pipe = (from, to) => {
      from.on('data', (chunk) => setTimeout(() => to.writable && to.write(chunk), oneWay));
      from.on('end', () => setTimeout(() => to.end(), oneWay));
      from.on('error', () => to.destroy());
    };
    pipe(client, upstream);
    pipe(upstream, client);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

// A one-node replica set, like Atlas (change streams available to the account-cache watcher).
const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
await replSet.waitUntilRunning();
const memberPort = Number(replSet.servers[0].instanceInfo.port);
const directUri = `mongodb://127.0.0.1:${memberPort}/?directConnection=true`;
const proxyPort = await latencyProxy(memberPort, DB_RTT);

process.env.NODE_ENV = process.env.NODE_ENV || 'production';
process.env.MONGODB_URI = `mongodb://127.0.0.1:${proxyPort}/?directConnection=true`;
process.env.MONGODB_DB = 'zorx_perf';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'perf-lab-secret-not-used-anywhere-else-0123456789';
process.env.CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || 'http://localhost:4173';

const { seedSynthetic } = await import('./seedSynthetic.js');
const mongoose = (await import('mongoose')).default;

// Seed fast over the direct connection, then serve over the delayed one.
await mongoose.connect(directUri, { dbName: 'zorx_perf' });
const seeded = await seedSynthetic();
await mongoose.disconnect();

const als = new AsyncLocalStorage();
const byRequestId = new Map();
const log = [];

// Same as config/db.js connectDB (Render: minPoolSize, otherwise driver defaults) plus command
// monitoring, and the account-cache change stream as server.js starts it.
mongoose.set('strictQuery', true);
const { env } = await import('../../src/config/env.js');
const { watchPrincipalChanges } = await import('../../src/services/principalWatch.js');
const dbReady = mongoose.connect(process.env.MONGODB_URI, { dbName: 'zorx_perf', monitorCommands: true, minPoolSize: env.mongoMinPoolSize }).then(() => {
  watchPrincipalChanges();
  const client = mongoose.connection.getClient();
  client.on('commandStarted', (e) => {
    const s = als.getStore();
    if (!s) return;
    if (s.inflight === 0) s.waves += 1;
    s.inflight += 1;
    s.cmds.push(`${e.commandName}:${e.command[e.commandName] ?? ''}`);
    byRequestId.set(e.requestId, s);
  });
  const done = (e) => {
    const s = byRequestId.get(e.requestId);
    if (!s) return;
    byRequestId.delete(e.requestId);
    s.inflight -= 1;
  };
  client.on('commandSucceeded', done);
  client.on('commandFailed', done);
  return mongoose.connection;
});

const express = (await import('express')).default;
const { createApp } = await import('../../src/app.js');
const app = createApp({ dbReady });
const outer = express();
outer.get('/__perf/log', (req, res) => res.json(log.splice(0)));
outer.get('/__perf/accounts', (req, res) => res.json(seeded));
outer.use((req, res, next) => {
  const stats = { cmds: [], waves: 0, inflight: 0 };
  let started = null;
  let serverMs = null;
  res.on('finish', () => {
    if (!req.originalUrl.startsWith('/api/')) return;
    log.push({
      method: req.method,
      url: req.originalUrl,
      status: res.statusCode,
      serverMs,
      dbCommands: stats.cmds.length,
      dbRoundTrips: stats.waves,
      bytes: Number(res.getHeader('content-length')) || null,
      encoding: res.getHeader('content-encoding') || null,
      cmds: stats.cmds,
    });
  });
  // India ↔ Render US: half before the app sees the request, half before the client gets the answer.
  const oneWay = API_RTT / 2;
  const end = res.end.bind(res);
  res.end = (...args) => {
    if (started !== null && serverMs === null) serverMs = +(Number(process.hrtime.bigint() - started) / 1e6).toFixed(1);
    setTimeout(() => end(...args), oneWay);
    return res;
  };
  setTimeout(() => {
    started = process.hrtime.bigint();
    als.run(stats, next);
  }, oneWay);
});
outer.use(app);
outer.listen(PORT, () => console.log(`[perf] API on http://localhost:${PORT} (API RTT ${API_RTT} ms, DB RTT ${DB_RTT} ms); accounts: ${seeded.employees.length} employees`));
