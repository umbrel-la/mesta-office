from alembic import op

revision = "0001_booking"
down_revision = None


def upgrade():
    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gist")
    op.execute("""
        CREATE TABLE deskbook.floors (
            id smallint PRIMARY KEY,
            name text NOT NULL
        )
    """)
    op.execute("""
        CREATE TABLE deskbook.resources (
            id text PRIMARY KEY,
            floor_id smallint NOT NULL REFERENCES deskbook.floors(id),
            name text NOT NULL,
            kind text NOT NULL CHECK (kind IN ('desk', 'room')),
            zone text NOT NULL,
            capacity smallint NOT NULL CHECK (capacity > 0),
            x smallint NOT NULL,
            y smallint NOT NULL,
            width smallint NOT NULL CHECK (width > 0),
            height smallint NOT NULL CHECK (height > 0)
        )
    """)
    op.execute("CREATE INDEX resources_by_floor ON deskbook.resources (floor_id, id)")
    op.execute("""
        CREATE TABLE deskbook.bookings (
            id uuid PRIMARY KEY,
            owner_id uuid NOT NULL,
            confirmation_key uuid NOT NULL,
            resource_id text NOT NULL REFERENCES deskbook.resources(id),
            starts_at timestamptz NOT NULL,
            ends_at timestamptz NOT NULL,
            period tstzrange GENERATED ALWAYS AS (tstzrange(starts_at, ends_at, '[)')) STORED,
            cancelled_at timestamptz,
            CONSTRAINT booking_time_order CHECK (starts_at < ends_at),
            CONSTRAINT booking_confirmation_key UNIQUE (owner_id, confirmation_key),
            CONSTRAINT booking_no_overlap EXCLUDE USING gist
                (resource_id WITH =, period WITH &&) WHERE (cancelled_at IS NULL)
        )
    """)
    op.execute("CREATE INDEX bookings_by_owner ON deskbook.bookings (owner_id, starts_at)")
    op.execute("CREATE INDEX bookings_by_resource ON deskbook.bookings (resource_id)")
    for table in ("floors", "resources", "bookings"):
        op.execute(f"ALTER TABLE deskbook.{table} ENABLE ROW LEVEL SECURITY")


def downgrade():
    op.execute("DROP TABLE deskbook.bookings, deskbook.resources, deskbook.floors")
