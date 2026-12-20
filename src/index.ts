import { Client } from "pg";

const respond = (status: number, data: object) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

function authorized(request: Request, secret: string) {
  if (!secret || secret.length < 32) return false;
  const encoder = new TextEncoder();
  const expected = encoder.encode("Bearer " + secret);
  const supplied = encoder.encode(request.headers.get("Authorization") ?? "");
  return supplied.length === expected.length && crypto.subtle.timingSafeEqual(supplied, expected);
}

async function readBooking(request: Request) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json")
    return respond(415, { error: "json_required" });
  const reader = request.body?.getReader();
  if (!reader) return respond(400, { error: "empty_body" });
  const bytes = new Uint8Array(1024);
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > bytes.length) {
      await reader.cancel();
      return respond(413, { error: "body_too_large" });
    }
    bytes.set(value, size);
    size += value.length;
  }
  const input: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
  if (!input || typeof input !== "object" || !("vehicle" in input) || !("start" in input)
      || Object.keys(input).length !== 2 || (input.vehicle !== "van" && input.vehicle !== "compact")
      || typeof input.start !== "string" || !/^20\d{2}-\d{2}-\d{2}T\d{2}:00:00Z$/.test(input.start)
      || !Number.isFinite(Date.parse(input.start))
      || new Date(input.start).toISOString() !== input.start.replace("Z", ".000Z")) {
    return respond(400, { error: "invalid_slot" });
  }
  return { vehicle: input.vehicle, start: input.start };
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/health" && request.method === "GET")
      return respond(200, { service: "ng-labs-booking-api", status: "alive" });
    if (pathname !== "/v1/bookings" && pathname !== "/ready")
      return respond(404, { error: "not_found" });
    if (!authorized(request, env.BOOKING_TOKEN)) return respond(401, { error: "unauthorized" });
    const ready = pathname === "/ready";
    if (request.method !== (ready ? "GET" : "POST")) return respond(405, { error: "method_not_allowed" });
    const key = request.headers.get("Idempotency-Key");
    if (!ready && (!key || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(key)))
      return respond(400, { error: "uuid_key_required" });
    const slot = ready ? null : await readBooking(request).catch(() => respond(400, { error: "invalid_json" }));
    if (slot instanceof Response) return slot;

    let client: Client | undefined;
    let phase = "connect";
    try {
      client = new Client({ connectionString: env.DB.connectionString, connectionTimeoutMillis: 4000, query_timeout: 5000 });
      await client.connect();
      if (!slot) {
        phase = "ready";
        await client.query("SELECT 1 FROM booking.reservations LIMIT 0");
        return respond(200, { status: "ready" });
      }
      phase = "reserve";
      const params = [key, slot.vehicle, slot.start];
      const inserted = await client.query<{ id: string }>(
        "INSERT INTO booking.reservations (request_key, vehicle, starts_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id",
        params
      );
      const row = inserted.rows[0];
      if (row) return respond(201, { id: row.id, ...slot });
      // A separate statement sees the winning commit under READ COMMITTED.
      phase = "replay";
      const prior = await client.query<{ id: string; same: boolean }>(
        "SELECT id, vehicle = $2 AND starts_at = $3 AS same FROM booking.reservations WHERE request_key = $1",
        params
      );
      const previous = prior.rows[0];
      if (previous?.same) return respond(200, { id: previous.id, ...slot });
      return respond(409, { error: previous ? "key_reused" : "slot_taken" });
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "";
      console.error({ phase, code: /^[A-Z0-9_]{4,24}$/.test(code) ? code : "DATABASE_ERROR" });
      return respond(503, { error: "database_unavailable" });
    } finally {
      if (client) ctx.waitUntil(client.end().catch(() => console.warn({ phase: "close" })));
    }
  }
} satisfies ExportedHandler<Env>;
