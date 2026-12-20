# A Worker is alive but cannot take a booking

**Controlled local experiment · 20 December 2026**

A green HTTP health check tells us that the Worker can answer. It does not tell us whether a request can reach its database. A useful failure report identifies the first layer that failed and gives the client a safe retry path.

## Reproduction

The test boots PostgreSQL 17.12, applies the SQL migration and creates a narrowly scoped login. It launches the built Worker in workerd with a local Hyperdrive binding. The first binding targets a database named `wrong_database`. The second uses `postgres` in the same cluster. The role, host, port, schema and code stay unchanged.

| Probe | Observed locally | What it establishes |
| --- | --- | --- |
| GET /ready against the incorrect target | 503, server log phase `connect`, SQLSTATE `3D000` | The PostgreSQL server responded and could not select the requested database. |
| GET /ready after changing only the database name | 200 | The connection and table permission check now succeed. |
| Eight distinct keys for one van and hour | One 201 and seven 409 responses | Exactly one request owns that slot. |
| Eight copies of one request for the compact car | One 201 and seven 200 responses with the same ID | A retry can recover the original booking. |
| Count after both races | Two rows | Each vehicle has exactly one reservation. |

## Diagnosis and fix

PostgreSQL classifies [3D000 as invalid_catalog_name](https://www.postgresql.org/docs/current/errcodes-appendix.html). The error happened before any reservation SQL ran. Changing a table policy, rotating a password or retrying a write would not correct a wrong database name. We corrected the target, reconnected and verified reads and writes separately. The client receives a generic failure without the connection string or driver message.

A hosted investigation would also check the deployed binding name and ID, origin host, TLS settings, direct endpoint, role and database. A local binding bypasses the hosted pool. Only a successful remote probe can validate that part of the path.

## Scope

This is a deliberately injected configuration error. It establishes no root cause for a third party's incident and makes no claim about production availability or latency.
