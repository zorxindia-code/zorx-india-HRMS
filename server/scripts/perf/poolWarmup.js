// Lab check: does pre-opening connections (minPoolSize) speed up the first parallel burst
// after a cold start? In-memory MongoDB behind a latency proxy (DB RTT 200 ms, no TLS —
// Atlas adds a TLS handshake per connection, so real savings would be larger).
import net from 'node:net';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const RTT = Number(process.env.PERF_DB_RTT_MS || 200);
function latencyProxy(targetPort, rttMs) {
  const server = net.createServer((client) => {
    const upstream = net.connect(targetPort, '127.0.0.1');
    const pipe = (from, to) => from.on('data', (chunk) => setTimeout(() => to.write(chunk), rttMs / 2));
    pipe(client, upstream); pipe(upstream, client);
    const end = () => { client.destroy(); upstream.destroy(); };
    client.on('error', end); upstream.on('error', end); client.on('close', end); upstream.on('close', end);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
}

const mem = await MongoMemoryServer.create();
const port = await latencyProxy(Number(new URL(mem.getUri()).port), RTT);
const seed = await mongoose.createConnection(mem.getUri(), { dbName: 'pool' }).asPromise();
await seed.collection('x').insertMany(Array.from({ length: 50 }, (_, i) => ({ i })));
await seed.close();

for (const minPoolSize of [0, 10, 0, 10]) {
  const conn = await mongoose.createConnection(`mongodb://127.0.0.1:${port}/`, { dbName: 'pool', minPoolSize }).asPromise();
  await new Promise((r) => setTimeout(r, 3000)); // the server has started; first request arrives later
  const t = Date.now();
  await Promise.all(Array.from({ length: 12 }, (_, i) => conn.collection('x').findOne({ i })));
  console.log(`minPoolSize=${minPoolSize}: first 12-query parallel burst ${Date.now() - t} ms`);
  await conn.close();
}
await mem.stop();
process.exit(0);
