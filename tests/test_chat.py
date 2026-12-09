import asyncio
import importlib.util
import json

import httpx
import pytest

from conftest import ROOT, TEST_DAY
from test_booking import active_count, confirm

spec = importlib.util.spec_from_file_location("mesta_chat", ROOT / "chat-api" / "app.py")
chat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(chat)


@pytest.fixture
def chat_env(monkeypatch, live):
    monkeypatch.setenv("OPENROUTER_API_KEY", "unit-test-no-provider-call")
    monkeypatch.setenv("BOOKING_MCP_URL", live.url + "/mcp")
    monkeypatch.setenv("MCP_TOKEN", live.env["MCP_TOKEN"])


def model(monkeypatch, resource="A-03", end="15:00"):
    slot = {"floor_id": 1, "date": TEST_DAY, "start": "14:00", "end": "15:00"}

    async def mock_completion(*args, tools=False):
        if tools:
            return {"tool_calls": [{"id": "tool_1", "type": "function", "function": {
                "name": "find_availability", "arguments": json.dumps({**slot, "kind": "desk"}),
            }}]}
        tool_message = json.loads(args[1][-1]["content"])
        ids = [item["id"] for item in tool_message["resources"]]
        assert "A-01" not in ids and "A-03" in ids
        return {"content": json.dumps({**slot, "action": "propose", "resource_id": resource, "end": end})}

    monkeypatch.setattr(chat, "completion", mock_completion)


def ask(message=f"Стол {TEST_DAY} с 14 до 15", history=None):
    async def request():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=chat.app),
                                     base_url="http://chat") as client:
            return await client.post("/api/chat/suggestions", json={"message": message, "floor_id": 1,
                                                                    "history": history or []})
    return asyncio.run(request())


def test_model_lookup_disallows_parallel_tool_calls():
    def respond(request):
        payload = json.loads(request.content)
        assert payload["parallel_tool_calls"] is False
        return httpx.Response(200, json={"choices": [{"message": {"content": "{}"}}]})

    async def request():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            await chat.completion(client, [], tools=True)

    asyncio.run(request())


def test_real_mcp_is_read_only_until_confirmation(chat_env, monkeypatch, guests, db):
    first, second = guests
    assert confirm(second, start="14:00", end="15:00").status_code == 201
    model(monkeypatch)
    result = ask()
    assert result.status_code == 200, result.text
    proposal = result.json()["proposal"]
    assert proposal["resource_id"] == "A-03"
    assert first.get("/bookings").json() == [] and active_count(db, "A-03") == 0
    assert confirm(first, resource=proposal["resource_id"], start=proposal["start"], end=proposal["end"]).status_code == 201


@pytest.mark.parametrize(("resource", "end", "reason"), [
    ("A-01", "15:00", "proposal_resource_mismatch"), ("A-03", "15:30", "proposal_slot_mismatch"),
])
def test_refuse_proposal_that_disagrees_with_mcp(chat_env, monkeypatch, guests, db, caplog, resource, end, reason):
    first, second = guests
    assert confirm(second, start="14:00", end="15:00").status_code == 201
    model(monkeypatch, resource, end)
    assert ask().status_code == 503
    assert f"stage=proposal_validation reason={reason}" in caplog.text
    assert first.get("/bookings").json() == [] and active_count(db, "A-03") == 0


def test_unavailable_mcp_leaves_booking_api_working(chat_env, monkeypatch, guests, db, caplog):
    first, _ = guests
    model(monkeypatch)
    monkeypatch.setenv("MCP_TOKEN", "incorrect")
    assert ask().status_code == 503
    assert "stage=mcp reason=upstream_http_401" in caplog.text
    assert first.get("/bookings").json() == []
    booking = confirm(first).json()
    assert first.delete(f"/bookings/{booking['id']}").status_code == 204
    assert active_count(db) == 0


def test_missing_model_key_gracefully_errors(chat_env, monkeypatch, guests, db):
    monkeypatch.delenv("OPENROUTER_API_KEY")
    assert ask().status_code == 503
    assert guests[0].get("/bookings").json() == []


@pytest.mark.parametrize(("action", "reason"), [
    ("clarify", "invalid_schema:literal_error"), ("propose", "proposal_without_lookup"),
])
def test_log_model_lookup_failure_without_echoing_response(chat_env, monkeypatch, caplog, action, reason):
    private_output = "example payload to keep out of logs"
    decision = {"action": "clarify", "missing": private_output} if action == "clarify" else {
        "action": "propose", "resource_id": private_output, "floor_id": 1,
        "date": TEST_DAY, "start": "14:00", "end": "15:00",
    }

    async def malformed_model(*args, **kwargs):
        return {"content": json.dumps(decision)}

    monkeypatch.setattr(chat, "completion", malformed_model)
    result = ask()
    assert result.status_code == 503
    assert result.json() == {"detail": "suggestion_unavailable"}
    assert f"stage=model_lookup reason={reason}" in caplog.text
    assert private_output not in caplog.text


@pytest.mark.parametrize(("message", "missing"), [("Переговорная завтра", "time"),
                                                 ("Переговорная с 14:00 до 15:00", "date"),
                                                 ("Найди стол", "both"),
                                                 ("Стол завтра с 14:00", "time")])
def test_incomplete_query_does_not_guess_slot(chat_env, monkeypatch, message, missing):
    async def no_lookup(*args, **kwargs):
        pytest.fail("An incomplete request should not reach the model")

    monkeypatch.setattr(chat, "completion", no_lookup)
    result = ask(message)
    assert result.status_code == 200
    assert result.json() == {"message": chat.CLARIFY[missing], "proposal": None}


def test_followup_supplies_missing_interval(chat_env, monkeypatch, guests, db):
    first, second = guests
    assert confirm(second, start="14:00", end="15:00").status_code == 201
    model(monkeypatch)
    history = [{"role": "user", "content": f"Стол {TEST_DAY}"},
               {"role": "assistant", "content": chat.CLARIFY["time"]}]
    result = ask("С 14:00 до 15:00", history)
    assert result.status_code == 200
    assert result.json()["proposal"]["resource_id"] == "A-03"
    assert first.get("/bookings").json() == []
