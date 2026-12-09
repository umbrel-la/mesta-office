"""Compare the same HTTP test on the dedicated test database, then restore the constraint."""
import subprocess
import sys

import psycopg

from conftest import ROOT, test_url

url = test_url()
subprocess.run([sys.executable, "-m", "pytest", "-q", "tests/test_booking.py::test_two_guests_compete_for_one_slot"],
               cwd=ROOT, check=True)
command = [sys.executable, "-m", "pytest", "-q", "-s", "tests/test_booking.py::test_two_guests_compete_for_one_slot"]
with psycopg.connect(url, autocommit=True) as connection:
    print("ALTER TABLE deskbook.bookings DROP CONSTRAINT booking_no_overlap;", flush=True)
    connection.execute("ALTER TABLE deskbook.bookings DROP CONSTRAINT booking_no_overlap")
    try:
        negative = subprocess.run(command, cwd=ROOT, capture_output=True, text=True)
        print(negative.stdout, negative.stderr, sep="")
    finally:
        print("ALTER TABLE deskbook.bookings ADD CONSTRAINT booking_no_overlap EXCLUDE USING gist "
              "(resource_id WITH =, period WITH &&) WHERE (cancelled_at IS NULL);", flush=True)
        connection.execute("""ALTER TABLE deskbook.bookings ADD CONSTRAINT booking_no_overlap
            EXCLUDE USING gist (resource_id WITH =, period WITH &&) WHERE (cancelled_at IS NULL)""")
print(f"Without constraint: pytest exit={negative.returncode}", flush=True)
positive = subprocess.run(command, cwd=ROOT, check=False)
print(f"Restored constraint: pytest exit={positive.returncode}", flush=True)
if (negative.returncode != 1 or "HTTP statuses=[201, 201]; active rows=2" not in negative.stdout
        or positive.returncode != 0):
    raise SystemExit(1)
