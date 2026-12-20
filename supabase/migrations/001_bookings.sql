BEGIN;
CREATE ROLE booking_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE SCHEMA booking;
REVOKE ALL ON SCHEMA booking FROM PUBLIC;
CREATE TABLE booking.reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_key uuid NOT NULL UNIQUE,
  vehicle text NOT NULL CHECK (vehicle IN ('van', 'compact')),
  starts_at timestamptz NOT NULL CHECK (
    date_trunc('hour', starts_at AT TIME ZONE 'UTC') = starts_at AT TIME ZONE 'UTC'
  ),
  UNIQUE (vehicle, starts_at)
);
REVOKE ALL ON booking.reservations FROM PUBLIC;
GRANT USAGE ON SCHEMA booking TO booking_worker;
GRANT SELECT, INSERT (request_key, vehicle, starts_at) ON booking.reservations TO booking_worker;
ALTER ROLE booking_worker SET statement_timeout = '3s';
COMMIT;
