BEGIN;
ALTER TABLE booking.reservations ENABLE ROW LEVEL SECURITY;
CREATE POLICY worker_read ON booking.reservations FOR SELECT TO booking_worker USING (true);
CREATE POLICY worker_insert ON booking.reservations FOR INSERT TO booking_worker WITH CHECK (true);
COMMIT;
