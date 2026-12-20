# Hosted verification · 20 December 2026

[Public liveness check](https://ng-labs-booking-api.bubnovev.workers.dev/health) · [Test script](../scripts/smoke.mjs) · [Local failure analysis](incident.md)

The hosted test called a standalone Cloudflare Worker connected through Hyperdrive to a Supabase PostgreSQL project. It used two fictional vehicles for the same synthetic hour. Neither the Worker nor the database handles customer data.

| Record | Value |
| --- | --- |
| Completed | 2026-12-20 16:03:33 UTC |
| Worker version | `1a6a6181-17b5-4623-8c75-c5e1b201c507` |
| Worker source | [078e577](https://github.com/bubnovev-create/ng-labs-booking-api/blob/078e5772bcd4f1d57c7bc09fa43ff47ea8d72f1e/src/index.ts) |
| Origin | Direct Supabase PostgreSQL endpoint, TLS required, query caching disabled |
| Test slot | 2065-02-04 20:00 UTC |
| Deployment | Wrangler from the maintainer's workstation |

## Observations

- Public GET /health returned 200. GET /ready returned 401 without a token and 200 with the service token.
- Eight distinct requests for the van produced one 201 and seven 409 responses. Replaying the winning key returned 200 with the same booking. Reusing it for another vehicle returned 409.
- Eight concurrent requests sharing a second key for the compact car produced one 201 and seven 200 responses. All eight returned the same ID.
- We checked the database independently with the following read-only query.

```sql
SELECT vehicle, count(*) AS bookings, count(distinct request_key) AS request_keys
FROM booking.reservations
WHERE starts_at = '2065-02-04T20:00:00Z'
GROUP BY vehicle ORDER BY vehicle;
```

| Vehicle | Bookings | Request keys |
| --- | ---: | ---: |
| compact | 1 | 1 |
| van | 1 | 1 |

Row-level security was enabled. The worker role could read and insert, with no update or delete privilege. Anonymous reads and authenticated end-user inserts were not granted. The Supabase Data API was disabled.

The hosted run verified the working connection and concurrency behavior. We injected the wrong database name only in the disposable local cluster. One successful run does not establish an uptime or throughput guarantee.

## Repeat with a dedicated demo deployment

Set BASE_URL to the exact workers.dev origin and BOOKING_TOKEN through a private secret store. Run `node scripts/smoke.mjs`. Each successful run writes two rows for a randomly selected synthetic hour. Do not run it against user data. The public health URL only demonstrates liveness.
