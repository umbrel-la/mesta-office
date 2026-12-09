import hmac
import logging
import os
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from itsdangerous import BadSignature, URLSafeTimedSerializer
from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import ToolAnnotations
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, OperationalError, SQLAlchemyError

from contracts import Availability, Confirmation, FreeResource, MOSCOW, Search, booking_json
from storage import DatabaseNotConfigured, availability, make_engine

COOKIE = "mesta_guest"
MAX_AGE = 60 * 60 * 24 * 90
logger = logging.getLogger(__name__)
mcp = FastMCP("Mesta Availability", stateless_http=True, json_response=True,
              transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False))


@mcp.tool(annotations=ToolAnnotations(readOnlyHint=True))
def find_availability(floor_id: int, date: str, start: str, end: str,
                      kind: Literal["desk", "room"]) -> Availability:
    """List currently free desks or rooms for a whole Moscow-time interval. Read-only."""
    search = Search(floor_id=floor_id, date=date, start=start, end=end)
    rows = availability(search.floor_id, *search.bounds, kind=kind)
    return Availability(**search.model_dump(), kind=kind, resources=[
        FreeResource.model_validate(row) for row in rows if row["status"] == "free"
    ])


mcp_http = mcp.streamable_http_app()


@asynccontextmanager
async def lifespan(_: FastAPI):
    async with mcp.session_manager.run():
        yield


app = FastAPI(title="Mesta Booking API", lifespan=lifespan)


@app.middleware("http")
async def response_policy(request: Request, call_next):
    if request.url.path.rstrip("/") == "/mcp":
        token = os.getenv("MCP_TOKEN")
        if not token and os.getenv("VERCEL"):
            return JSONResponse({"detail": "mcp_not_configured"}, status_code=503)
        if token and not hmac.compare_digest(request.headers.get("Authorization", "").encode(),
                                             f"Bearer {token}".encode()):
            return JSONResponse({"detail": "mcp_unauthorized"}, status_code=401)
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(SQLAlchemyError)
@app.exception_handler(DatabaseNotConfigured)
async def database_error(_: Request, exc: Exception):
    logger.error("Database operation failed: %s", type(exc).__name__)
    return JSONResponse({"detail": "database_unavailable"}, status_code=503)


def session_signer():
    secret = os.getenv("SESSION_SECRET", "")
    if len(secret) < 32:
        raise HTTPException(503, "session_not_configured")
    return URLSafeTimedSerializer(secret, salt="mesta-guest-v1")


def guest(request: Request) -> UUID | None:
    cookie = request.cookies.get(COOKIE)
    if cookie:
        try:
            return UUID(session_signer().loads(cookie, max_age=MAX_AGE))
        except (BadSignature, ValueError):
            pass
    return None


def require_guest(request: Request) -> UUID:
    owner = guest(request)
    if owner is None:
        raise HTTPException(401, "session_required")
    return owner


@app.get("/health")
def health():
    return {"service": "booking", "status": "ok"}


@app.get("/api/booking/floors")
def floors(request: Request, response: Response):
    with make_engine().connect() as connection:
        result = [dict(row) for row in connection.execute(text(
            "SELECT id, name FROM deskbook.floors ORDER BY id"
        )).mappings()]
    if guest(request) is None:
        response.set_cookie(COOKIE, session_signer().dumps(str(uuid4())), max_age=MAX_AGE,
                            httponly=True, samesite="lax", path="/api/booking",
                            secure=bool(os.getenv("VERCEL")) or os.getenv("COOKIE_SECURE") == "1")
    return result


@app.get("/api/booking/availability")
def get_availability(request: Request, search: Annotated[Search, Query()]):
    return availability(search.floor_id, *search.bounds, owner=guest(request))


BOOKING_SELECT = """
    SELECT b.*, r.name, r.kind, r.floor_id FROM deskbook.bookings b
    JOIN deskbook.resources r ON r.id = b.resource_id
"""


@app.get("/api/booking/bookings")
def my_bookings(request: Request):
    owner = require_guest(request)
    with make_engine().connect() as connection:
        rows = connection.execute(text(BOOKING_SELECT +
            "WHERE b.owner_id = :owner ORDER BY b.starts_at DESC, b.id"), {"owner": owner}).mappings()
        return [booking_json(row) for row in rows]


def write_confirmation(params):
    with make_engine().begin() as connection:
        # Serialize replays of this confirmation, not reservations for the resource.
        connection.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:scope, 0))"),
                           {"scope": f"{params['owner']}:{params['key']}"})
        previous = connection.execute(text(BOOKING_SELECT +
            "WHERE b.owner_id = :owner AND b.confirmation_key = :key"), params).mappings().one_or_none()
        if previous:
            if (previous["resource_id"], previous["starts_at"], previous["ends_at"]) != (
                    params["resource"], params["start"], params["end"]):
                raise HTTPException(409, "confirmation_key_reused")
            return booking_json(previous), 200
        if params["start"] < datetime.now(MOSCOW):
            raise HTTPException(422, "booking_in_past")
        connection.execute(text("""
            INSERT INTO deskbook.bookings
                (id, owner_id, confirmation_key, resource_id, starts_at, ends_at)
            VALUES (:id, :owner, :key, :resource, :start, :end)
        """), params)
        row = connection.execute(text(BOOKING_SELECT + "WHERE b.id = :id"), params).mappings().one()
        return booking_json(row), 201


@app.post("/api/booking/bookings", status_code=201)
def confirm(request: Request, response: Response, selection: Confirmation,
            key: Annotated[UUID, Header(alias="Idempotency-Key")]):
    owner = require_guest(request)
    start, end = selection.bounds
    params = {"owner": owner, "key": key, "resource": selection.resource_id,
              "start": start, "end": end, "id": uuid4()}
    for attempt in range(2):
        try:
            booking, response.status_code = write_confirmation(params)
            return booking
        except IntegrityError as error:
            if error.orig.sqlstate == "23P01":
                raise HTTPException(409, "resource_taken") from None
            if error.orig.sqlstate == "23503":
                raise HTTPException(404, "resource_not_found") from None
            raise
        except OperationalError as error:
            # A PostgreSQL deadlock aborts the transaction. Retry it once with the same key.
            if attempt or getattr(error.orig, "sqlstate", None) != "40P01":
                raise


@app.delete("/api/booking/bookings/{booking_id}", status_code=204)
def cancel(request: Request, booking_id: UUID):
    owner = require_guest(request)
    with make_engine().begin() as connection:
        result = connection.execute(text("""
            UPDATE deskbook.bookings SET cancelled_at = coalesce(cancelled_at, now())
            WHERE id = :id AND owner_id = :owner
        """), {"id": booking_id, "owner": owner})
        if not result.rowcount:
            raise HTTPException(404, "booking_not_found")


app.mount("/", mcp_http)
