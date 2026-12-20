# NG Labs · Booking API

[![Booking API](https://github.com/bubnovev-create/ng-labs-booking-api/actions/workflows/check.yml/badge.svg)](https://github.com/bubnovev-create/ng-labs-booking-api/actions/workflows/check.yml)

What happens if eight people request the same van at 09:00, or a mobile client retries after losing its connection? This small TypeScript Worker demonstrates both races using PostgreSQL constraints. It also reproduces a failed database connection and tests the repair.

**[Hosted results](docs/cloud-check.md)** · 18 booking requests, two vehicles, two rows verified directly in Supabase. [Check Worker health](https://ng-labs-booking-api.bubnovev.workers.dev/health).

**Local test scope** · This is a standalone engineering demo by Evgenii Dmitriev. The integration suite runs real PostgreSQL 17 and Cloudflare's local Workers runtime with a simulated Hyperdrive binding. The test does not contact Supabase or measure hosted Hyperdrive performance. No customer data, payment processing or client incident is involved.

- [Read the failure analysis](docs/incident.md)
- [Inspect the integration tests](test/booking.test.mjs)
- [Review the Worker](src/index.ts) and [SQL migrations](supabase/migrations)
- [Run on a separate Supabase project](docs/deploy.md)

## Run the full check

Use Node.js 24 and npm as a non-root user on macOS or Linux.

```sh
npm ci
npm test
```

The command generates Worker types, type-checks TypeScript, builds the deployment bundle in dry-run mode and starts a disposable PostgreSQL cluster on loopback with a random port and credentials. No provider account or Docker daemon is required. The expected connection error is part of the test.

## API contract

| Request | Access | Response |
| --- | --- | --- |
| GET /health | Public | 200 if the Worker responds, even when the database is down |
| GET /ready | Bearer | 200 if the role can query the reservations table, otherwise 503 |
| POST /v1/bookings | Bearer + Idempotency-Key | 201 created, 200 replay, 409 conflict |

Each booking covers one UTC hour. Vehicles are synthetic identifiers `van` and `compact`. The demo permits historical dates so that fixtures remain reproducible. No personal details are accepted. The service token represents a single trusted service, so keys share one namespace. Multi-tenant systems should scope keys by authenticated tenant.

```sh
# Set BASE_URL and BOOKING_TOKEN in your environment before using the hosted endpoint.
curl -i "$BASE_URL/v1/bookings" \
  -H "Authorization: Bearer $BOOKING_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 73ffa608-30d4-4f28-a290-31c6b9040657' \
  --data '{"vehicle":"van","start":"2031-08-11T09:00:00Z"}'
```

Run twice to see the same ID. Change the key for the same slot to get `slot_taken`. Reuse the original winning key with a different vehicle to get `key_reused`. Failed attempts do not reserve keys. A caller that receives 503 or loses the response should retry the identical payload with its original key and bounded backoff.

## Why this works

The database arbitrates the write. Unique constraints cover the booking slot and request key. An insert that loses a race returns no row. A second statement under READ COMMITTED can see the winning transaction and distinguish a retry from a conflicting request. This assumes immutable reservations and uncached reads. A single check followed by an unguarded insert would let concurrent callers make decisions using the same stale observation.

The hosted design is a dedicated workers.dev Worker → Hyperdrive (query caching disabled) → direct Supabase PostgreSQL endpoint. The Worker never stores a Supabase admin key. The GitHub Actions deployment job requires a separate per-Worker credential. Tests run without any cloud secrets.
