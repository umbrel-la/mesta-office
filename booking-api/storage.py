import os
from functools import lru_cache

from sqlalchemy import create_engine, text
from sqlalchemy.pool import NullPool


class DatabaseNotConfigured(RuntimeError):
    pass


@lru_cache
def make_engine():
    url = os.getenv("DATABASE_URL")
    if not url:
        raise DatabaseNotConfigured("DATABASE_URL is not set")
    if url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+psycopg://", 1)
    return create_engine(
        url,
        poolclass=NullPool,
        connect_args={"prepare_threshold": None, "connect_timeout": 5},
    )


def availability(floor_id, start, end, owner=None, kind=None):
    with make_engine().connect() as connection:
        rows = connection.execute(text("""
            SELECT r.*, CASE
                WHEN conflicts.total = 0 THEN 'free'
                WHEN conflicts.total = conflicts.mine THEN 'mine'
                ELSE 'busy'
            END AS status
            FROM deskbook.resources r
            CROSS JOIN LATERAL (
                SELECT count(*) AS total,
                    count(*) FILTER (WHERE b.owner_id = :owner) AS mine
                FROM deskbook.bookings b
                WHERE b.resource_id = r.id AND b.cancelled_at IS NULL
                    AND b.period && tstzrange(:start, :end, '[)')
            ) conflicts
            WHERE r.floor_id = :floor AND (CAST(:kind AS text) IS NULL OR r.kind = :kind)
            ORDER BY r.id
        """), {"floor": floor_id, "start": start, "end": end, "owner": owner,
                 "kind": kind}).mappings()
        return [dict(row) for row in rows]
