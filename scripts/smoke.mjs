// Writes exactly two synthetic reservations on a successful fresh run.
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
const base = process.env.BASE_URL;
const token = process.env.BOOKING_TOKEN;
assert.match(base ?? '', /^https:\/\/ng-labs-booking-api\.[a-z0-9-]+\.workers\.dev$/);
assert.match(token ?? '', /^[0-9a-f]{64}$/);
const headers = {Authorization: 'Bearer ' + token};
const iso = new Date(Date.UTC(2032, 0, 1, randomInt(24*365*50))).toISOString().replace('.000Z','Z');
const call = async (path, init = {}) => {
  const res = await fetch(base + path, { ...init, redirect:'error', signal:AbortSignal.timeout(25000) });
  return { status: res.status, body: await res.json() };
};
const probe = await call('/health');
assert.equal(probe.status,200);
assert.equal(probe.body.service,'ng-labs-booking-api');
const unauth = await call('/ready');
assert.equal(unauth.status,401);
const ready = await call('/ready',{headers});
console.log('health, unauthenticated ready, authenticated ready',probe.status,unauth.status,ready.status);
assert.equal(ready.status,200);
const book = async (vehicle,key) => call('/v1/bookings',{
  method: 'POST', headers:{...headers,'Content-Type':'application/json','Idempotency-Key':key},
  body: JSON.stringify({vehicle,start:iso})
});
const keys=Array.from({length:8},()=>randomUUID());
const requests=await Promise.all(keys.map(key=>book('van',key)));
const statuses=requests.map(x=>x.status).sort();
assert.deepEqual(statuses,[201,409,409,409,409,409,409,409]);
const winner=requests.findIndex(x=>x.status===201);
assert.ok(requests[winner].body.id);
assert.equal(requests.filter(x=>x.body.error==='slot_taken').length,7);
const replay=await book('van',keys[winner]);
assert.equal(replay.status,200);
assert.deepEqual(replay.body,requests[winner].body);
const changed=await book('compact',keys[winner]);
assert.equal(changed.status,409);
assert.equal(changed.body.error,'key_reused');
const key=randomUUID();
const parallel=await Promise.all(Array.from({length:8},()=>book('compact',key)));
const retries=parallel.map(x=>x.status).sort();
assert.deepEqual(retries,[200,200,200,200,200,200,200,201]);
assert.ok(parallel[0].body.id);
assert.notEqual(parallel[0].body.id,requests[winner].body.id);
assert.equal(new Set(parallel.map(x=>x.body.id)).size,1);
console.log(JSON.stringify({at:new Date().toISOString(),slot:iso,distinctKeys:statuses,winningReplay:replay.status,changedPayload:changed.status,sameKey:retries,uniqueIdsForRetries:1}));
