import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import EmbeddedPostgres from 'embedded-postgres';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

async function availablePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

test('booking API on workerd and a disposable PostgreSQL cluster', {timeout: 90000}, async t => {
  const port = await availablePort();
  const databaseDir = await mkdtemp(join(tmpdir(), 'booking-'));
  const password = randomBytes(24).toString('hex');
  const token = randomBytes(24).toString('hex');
  const pg = new EmbeddedPostgres({
    databaseDir, user: 'postgres', password: randomUUID(), port,
    authMethod: 'scram-sha-256', persistent: true,
    postgresFlags: ['-h','127.0.0.1', '-k', databaseDir],
    onLog: () => {}, onError: () => {}
  });
  await pg.initialise();
  await pg.start();
  t.after(async () => {
    await pg.stop();
    await rm(databaseDir, { recursive: true, force: true });
  });
  const admin = pg.getPgClient('postgres');
  await admin.connect();
  try {
    await admin.query(await readFile('supabase/migrations/001_bookings.sql','utf8'));
    await admin.query(await readFile('supabase/migrations/002_role_policies.sql','utf8'));
    const guard = await admin.query(`
      SELECT relrowsecurity AS rls,
        has_table_privilege('booking_worker',oid,'UPDATE') AS can_update,
        has_table_privilege('booking_worker',oid,'DELETE') AS can_delete
      FROM pg_class WHERE oid='booking.reservations'::regclass
    `);
    assert.deepEqual(guard.rows, [{ rls: true, can_update: false, can_delete: false }]);
    // Generated hex only, scoped to the disposable cluster.
    await admin.query("ALTER ROLE booking_worker LOGIN PASSWORD '" + password + "'");
    const result = await admin.query("SELECT current_setting('server_version') AS version, has_table_privilege('booking_worker','booking.reservations','DELETE') AS can_delete");
    assert.equal(result.rows[0].can_delete, false);
    t.diagnostic('PostgreSQL ' + result.rows[0].version);
  } finally { await admin.end(); }

  const config = JSON.parse(await readFile('wrangler.jsonc','utf8'));
  const runtime = database => new Miniflare(convertV4MiniflareOptions({
    modules: true, scriptPath: 'dist/index.js',
    compatibilityFlags: config.compatibility_flags, compatibilityDate: config.compatibility_date,
    bindings: { BOOKING_TOKEN: token },
    hyperdrives: { [config.hyperdrive[0].binding]: 'postgresql://booking_worker:' + password + '@127.0.0.1:' + port + '/' + database }
  }));
  const auth = { Authorization: 'Bearer ' + token };
  const url = 'http://localhost';
  const bad = runtime('wrong_database');
  try {
    const result = await bad.dispatchFetch(url + '/ready', { headers: auth });
    assert.equal(result.status, 503);
    assert.deepEqual(await result.json(), { error: 'database_unavailable' });
    t.diagnostic('Wrong database rejected with 503');
  } finally { await bad.dispose(); }

  const worker = runtime('postgres');
  try {
    const get = (path, headers = auth) => worker.dispatchFetch(url + path, {headers});
    const start = '2031-08-11T09:00:00Z';
    const slot = { vehicle: 'van', start };
    const book = async (key, value = slot, content = 'application/json') => {
      const response = await worker.dispatchFetch(url + '/v1/bookings', {
        method: 'POST', headers: {...auth, 'Content-Type': content, 'Idempotency-Key': key},
        body: typeof value === 'string' ? value : JSON.stringify(value)
      });
      return { status: response.status, data: await response.json() };
    };
    await t.test('health, auth and corrected database', async () => {
      assert.equal((await get('/health', {})).status, 200);
      assert.equal((await get('/ready', {})).status, 401);
      assert.equal((await get('/ready', {Authorization:'Bearer ' + 'q'.repeat(token.length)})).status, 401);
      assert.equal((await get('/v1/bookings')).status, 405);
      assert.equal((await get('/ready')).status, 200);
    });
    await t.test('reject malformed payloads, unsupported content and invalid times', async () => {
      assert.equal((await book('x')).status, 400);
      assert.equal((await book(randomUUID(), '{')).status, 400);
      assert.equal((await book(randomUUID(), slot, 'text/plain')).status, 415);
      assert.equal((await book(randomUUID(), 'a'.repeat(1025))).status, 413);
      for (const partial of [{vehicle: 'truck'}, {start: '2031-02-29T09:00:00Z'}, {start:'2031-08-11T09:30:00Z'}, {email: 'unexpected'}]) {
        assert.equal((await book(randomUUID(), {...slot, ...partial})).status, 400);
      }
    });
    await t.test('eight contenders, one reservation, seven conflicts', async () => {
      const keys = Array.from({length:8}, () => randomUUID());
      const responses = await Promise.all(keys.map(k => book(k)));
      assert.deepEqual(responses.map(x=>x.status).sort(), [201,409,409,409,409,409,409,409]);
      const index = responses.findIndex(x=>x.status === 201);
      assert.deepEqual(await book(keys[index]), { status:200, data:responses[index].data });
      assert.deepEqual(await book(keys[index], {...slot,vehicle:'compact'}), {status:409,data:{error:'key_reused'}});
      assert.deepEqual(await book(randomUUID()), {status:409,data:{error:'slot_taken'}});
    });
    await t.test('eight parallel retries return one ID for the other vehicle', async () => {
      const key = randomUUID();
      const results = await Promise.all(Array.from({length:8}, () => book(key, {...slot,vehicle:'compact'})));
      assert.deepEqual(results.map(r => r.status).sort(), [200,200,200,200,200,200,200,201]);
      assert.equal(new Set(results.map(r => r.data.id)).size, 1);
      const count = pg.getPgClient('postgres');
      await count.connect();
      try {
        const r = await count.query('SELECT count(*)::int AS total FROM booking.reservations');
        assert.equal(r.rows[0].total, 2);
      } finally { await count.end(); }
    });
  } finally { await worker.dispose(); }
});
