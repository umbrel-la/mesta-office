-- Run once as the migration administrator after creating a LOGIN role named mesta_runtime.
-- Only the Booking API uses this role; guest ownership is enforced in its REST routes.
GRANT USAGE ON SCHEMA deskbook TO mesta_runtime;
GRANT SELECT ON deskbook.floors, deskbook.resources TO mesta_runtime;
GRANT SELECT, INSERT ON deskbook.bookings TO mesta_runtime;
GRANT UPDATE (cancelled_at) ON deskbook.bookings TO mesta_runtime;

CREATE POLICY floors_runtime ON deskbook.floors FOR SELECT TO mesta_runtime USING (true);
CREATE POLICY resources_runtime ON deskbook.resources FOR SELECT TO mesta_runtime USING (true);
CREATE POLICY bookings_runtime ON deskbook.bookings TO mesta_runtime USING (true) WITH CHECK (true);
