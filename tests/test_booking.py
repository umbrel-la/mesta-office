import importlib
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Barrier
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException, Response
from psycopg.errors import DeadlockDetected
from sqlalchemy.exc import OperationalError

from conftest import BOOKING, TEST_DAY, freeze_clock


def confirm(client, resource="A-01", start="10:00", end="11:00", key=None, date=TEST_DAY):
    return client.post("/bookings", headers={"Idempotency-Key": str(key or uuid4())},
                       json={"resource_id": resource, "date": date, "start": start, "end": end})


def active_count(db, resource="A-01"):
    row = db.execute("""SELECT count(*) FROM deskbook.bookings WHERE resource_id = %s
        AND period && tstzrange(%s, %s, '[)') AND cancelled_at IS NULL""",
        (resource, f"{TEST_DAY} 00:00+03", f"{TEST_DAY} 23:59+03")).fetchone()
    return row[0]


def parallel(left, right):
    barrier = Barrier(2, timeout=5)

    def submit(call):
        barrier.wait()
        return call()

    with ThreadPoolExecutor(max_workers=2) as executor:
        first, second = (executor.submit(submit, call) for call in (left, right))
        return first.result(), second.result()


def availability(client, resource="A-01"):
    response = client.get("/availability", params={"floor_id": 1, "date": TEST_DAY,
                                                      "start": "10:00", "end": "11:00"})
    response.raise_for_status()
    return next(row["status"] for row in response.json() if row["id"] == resource)


def test_create_and_reject_invalid_without_write(guests, db):
    guest, _ = guests
    assert confirm(guest, resource="unknown").status_code == 404
    assert confirm(guest, date="2099-02-31").status_code == 422
    assert confirm(guest, start="10:00", end="10:00").status_code == 422
    assert confirm(guest, start="12:00", end="09:00").status_code == 422
    assert confirm(guest, start="24:00").status_code == 422
    assert active_count(db) == 0
    result = confirm(guest)
    assert result.status_code == 201
    assert {key: result.json()[key] for key in ("resource_id", "date", "start", "end")} == {
        "resource_id": "A-01", "date": TEST_DAY, "start": "10:00", "end": "11:00",
    }
    stored = db.execute("""SELECT starts_at AT TIME ZONE 'UTC', ends_at AT TIME ZONE 'UTC'
        FROM deskbook.bookings WHERE id = %s""", (result.json()["id"],)).fetchone()
    assert tuple(value.strftime("%H:%M") for value in stored) == ("07:00", "08:00")
    assert active_count(db) == 1


def test_rejects_yesterday_and_today_started_interval(guests):
    guest, _ = guests
    now = datetime.now(ZoneInfo("Europe/Moscow"))
    yesterday = (now.date() - timedelta(days=1)).isoformat()
    for day, start, end in ((yesterday, "10:00", "11:00"), (now.date().isoformat(), "00:00", "23:59")):
        result = confirm(guest, date=day, start=start, end=end)
        assert result.status_code == 422 and result.json()["detail"] == "booking_in_past"
    assert guest.get("/bookings").json() == []


def test_replay_of_existing_booking_after_start(monkeypatch, db_url, guests, db):
    guest, _ = guests
    key = uuid4()
    first = confirm(guest, key=key)
    assert first.status_code == 201
    booking_id = first.json()["id"]
    owner = db.execute("SELECT owner_id FROM deskbook.bookings WHERE id = %s", (booking_id,)).fetchone()[0]
    monkeypatch.syspath_prepend(str(BOOKING))
    monkeypatch.setenv("DATABASE_URL", db_url)
    booking = importlib.import_module("app")
    monkeypatch.setattr(booking, "require_guest", lambda _: owner)
    freeze_clock(monkeypatch, booking, datetime.fromisoformat(f"{TEST_DAY}T10:01:00+03:00"))
    selection = booking.Confirmation(resource_id="A-01", date=TEST_DAY, start="10:00", end="11:00")
    response = Response()
    repeated = booking.confirm(None, response, selection, key)
    assert response.status_code == 200 and str(repeated["id"]) == booking_id
    with pytest.raises(HTTPException) as past:
        booking.confirm(None, Response(), selection, uuid4())
    assert (past.value.status_code, past.value.detail) == (422, "booking_in_past")
    assert active_count(db) == 1


def test_overlap_adjacent_and_different_resources(guests, db):
    first, second = guests
    assert confirm(first).status_code == 201
    overlap = confirm(second, start="10:59", end="11:30")
    assert (overlap.status_code, overlap.json()["detail"]) == (409, "resource_taken")
    assert confirm(second, start="11:00", end="12:00").status_code == 201
    assert confirm(second, resource="A-02").status_code == 201
    assert active_count(db) == 2 and active_count(db, "A-02") == 1


def test_two_guests_compete_for_one_slot(guests, db):
    first, second = guests
    assert first.cookies.get("mesta_guest") != second.cookies.get("mesta_guest")
    assert availability(first) == availability(second) == "free"
    key_a, key_b = uuid4(), uuid4()
    responses = parallel(lambda: confirm(first, key=key_a), lambda: confirm(second, key=key_b))
    statuses = sorted(response.status_code for response in responses)
    count = active_count(db)
    print(f"HTTP statuses={statuses}; active rows={count}")
    assert (statuses, count) == ([201, 409], 1)
    assert next(response for response in responses if response.status_code == 409).json()["detail"] == "resource_taken"


def test_deadlock_retries_confirmation_and_returns_slot_conflict(monkeypatch, db_url, guests, db):
    owner, _ = guests
    assert confirm(owner).status_code == 201
    monkeypatch.syspath_prepend(str(BOOKING))
    monkeypatch.setenv("DATABASE_URL", db_url)
    booking = importlib.import_module("app")
    monkeypatch.setattr(booking, "require_guest", lambda _: uuid4())
    write = booking.write_confirmation
    attempts = []

    def write_after_deadlock(params):
        attempts.append(params.copy())
        if len(attempts) == 1:
            raise OperationalError("INSERT", None, DeadlockDetected())
        return write(params)

    monkeypatch.setattr(booking, "write_confirmation", write_after_deadlock)
    with pytest.raises(HTTPException) as conflict:
        booking.confirm(None, Response(), booking.Confirmation(resource_id="A-01", date=TEST_DAY,
                                                               start="10:00", end="11:00"), uuid4())
    assert (conflict.value.status_code, conflict.value.detail) == (409, "resource_taken")
    assert len(attempts) == 2 and attempts[0] == attempts[1]
    assert active_count(db) == 1


def test_sequential_idempotency_and_payload_binding(guests, db):
    first, second = guests
    key = uuid4()
    original, retry = confirm(first, key=key), confirm(first, key=key)
    assert (original.status_code, retry.status_code) == (201, 200)
    assert original.json()["id"] == retry.json()["id"]
    changed = confirm(first, key=key, start="11:00", end="12:00")
    assert (changed.status_code, changed.json()["detail"]) == (409, "confirmation_key_reused")
    assert active_count(db) == 1
    assert confirm(second, key=key, resource="A-02").status_code == 201


def test_parallel_idempotency(guests, db):
    same_guest, _ = guests
    key = uuid4()
    first, second = parallel(lambda: confirm(same_guest, key=key), lambda: confirm(same_guest, key=key))
    assert sorted([first.status_code, second.status_code]) == [200, 201]
    assert first.json()["id"] == second.json()["id"]
    assert active_count(db) == 1


def test_cancel_owned_booking_and_release_slot(guests, db):
    owner, stranger = guests
    key = uuid4()
    booking_id = confirm(owner, key=key).json()["id"]
    route = f"/bookings/{booking_id}"
    assert availability(owner) == "mine" and availability(stranger) == "busy"
    assert stranger.get("/bookings").json() == []
    assert stranger.delete(route).status_code == 404
    assert owner.delete(route).status_code == 204
    assert owner.delete(route).status_code == 204
    replay = confirm(owner, key=key).json()
    assert replay["id"] == booking_id and replay["status"] == "cancelled"
    assert availability(stranger) == "free" and active_count(db) == 0
    assert confirm(stranger).status_code == 201


def test_session_and_booking_survive_restart(guests, db, live):
    owner, _ = guests
    first = confirm(owner).json()
    second = confirm(owner, start="11:00", end="12:00").json()
    assert owner.delete(f"/bookings/{second['id']}").status_code == 204
    live.stop()
    live.start()
    rows = owner.get("/bookings").json()
    assert {row["id"]: row["status"] for row in rows} == {first["id"]: "active", second["id"]: "cancelled"}
