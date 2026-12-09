from alembic import op

revision = "0002_extension_schema"
down_revision = "0001_booking"


def upgrade():
    op.execute("CREATE SCHEMA IF NOT EXISTS extensions")
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (
                SELECT 1 FROM pg_extension e
                JOIN pg_namespace n ON n.oid = e.extnamespace
                WHERE e.extname = 'btree_gist' AND n.nspname = 'public'
            ) THEN
                ALTER EXTENSION btree_gist SET SCHEMA extensions;
            END IF;
        END $$
    """)


def downgrade():
    op.execute("ALTER EXTENSION btree_gist SET SCHEMA public")
