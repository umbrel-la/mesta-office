import os
import socket
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

import httpx
import psycopg
import pytest
from psycopg.conninfo import conninfo_to_dict

ROOT = Path(__file__).resolve().parents[1]
BOOKING = ROOT / "booking-api"
TEST_DB = "mesta_integration_test"
TEST_DAY = "2099-05-18"


def freeze_clock(monkeypatch, module, instant):
    class FixedClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return instant.astimezone(tz) if tz else instant.replace(tzinfo=None)

    monkeypatch.setattr(module, "datetime", FixedClock)


def test_url() -> str:
    url = os.environ.get("TEST_DATABASE_URL", "").replace("postgresql+psycopg://", "postgresql://", 1)
    if not url or conninfo_to_dict(url).get("dbname") != TEST_DB:
        raise RuntimeError(f"TEST_DATABASE_URL must name the dedicated {TEST_DB} database")
    return url


@pytest.fixture(scope="session")
def db_url():
    url = test_url()
    env = {**os.environ, "DATABASE_URL": url}
    for command in (["-m", "alembic", "upgrade", "head"], ["seed.py"]):
        subprocess.run([sys.executable, *command], cwd=BOOKING, env=env, check=True)
    return url


class LiveServer:
    def __init__(self, url, log):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            self.port = listener.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"
        self.env = {**os.environ, "DATABASE_URL": url,
                    "SESSION_SECRET": "integration-test-session-secret-stays-on-restart",
                    "MCP_TOKEN": "integration-test-mcp-token"}
        self.log = log
        self.process = None

    def start(self):
        with self.log.open("w", encoding="utf-8") as output:
            self.process = subprocess.Popen(
                [sys.executable, "-m", "uvicorn", "app:app", "--port", str(self.port)],
                cwd=BOOKING, env=self.env, stdout=output, stderr=subprocess.STDOUT,
            )
        with httpx.Client(timeout=1) as client:
            for _ in range(100):
                if self.process.poll() is not None:
                    break
                try:
                    if client.get(self.url + "/health").status_code == 200:
                        return
                except httpx.TransportError:
                    time.sleep(.08)
        self.stop()
        raise RuntimeError(self.log.read_text(encoding="utf-8", errors="replace"))

    def stop(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            self.process.wait(timeout=10)


@pytest.fixture(scope="session")
def live(db_url, tmp_path_factory):
    server = LiveServer(db_url, tmp_path_factory.mktemp("uvicorn") / "server.log")
    server.start()
    try:
        yield server
    finally:
        server.stop()


@pytest.fixture
def db(db_url):
    with psycopg.connect(db_url, autocommit=True) as connection:
        cleanup = "DELETE FROM deskbook.bookings WHERE (starts_at AT TIME ZONE 'Europe/Moscow')::date = %s"
        connection.execute(cleanup, (TEST_DAY,))
        try:
            yield connection
        finally:
            connection.execute(cleanup, (TEST_DAY,))


@pytest.fixture
def guests(live):
    base = live.url + "/api/booking"
    with httpx.Client(base_url=base) as first, httpx.Client(base_url=base) as second:
        for client in (first, second):
            assert client.get("/floors").status_code == 200
        yield first, second
