import asyncio
import importlib.util
import json
from datetime import datetime

import httpx
import pytest

from conftest import ROOT, TEST_DAY, freeze_clock
from test_booking import active_count, confirm

spec = importlib.util.spec_from_file_location("mesta_chat", ROOT / "chat-api" / "app.py")
chat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(chat)


@pytest.fixture
def chat_env(monkeypatch, live):
    monkeypatch.setenv("OPENROUTER_API_KEY", "unit-test-no-provider-call")
    monkeypatch.setenv("BOOKING_MCP_URL", live.url + "/mcp")
    monkeypatch.setenv("MCP_TOKEN", live.env["MCP_TOKEN"])


def model(monkeypatch, resource="A-03", end="15:00", extra_end=None, chosen_index=None):
    slot = {"floor_id": 1, "date": TEST_DAY, "start": "14:00", "end": "15:00"}

    async def mock_completion(*args, tools=False, with_tool_history=True):
        if not with_tool_history:
            return {"content": json.dumps({"index": chosen_index})}
        if tools:
            ends = [slot["end"]] if extra_end is None else [slot["end"], extra_end]
            return {"tool_calls": [{"id": f"tool_{index}", "type": "function", "function": {
                "name": "find_availability", "arguments": json.dumps({
                    **slot, "end": lookup_end, "kind": "desk",
                    "date_source": TEST_DAY, "start_source": "с 14", "end_source": "до 15",
                }),
            }} for index, lookup_end in enumerate(ends)]}
        calls = args[1][-2]["tool_calls"]
        assert len(calls) == 1 and calls[0]["id"] == args[1][-1]["tool_call_id"]
        tool_message = json.loads(args[1][-1]["content"])
        ids = [item["id"] for item in tool_message["resources"]]
        assert "A-01" not in ids and "A-03" in ids
        return {"content": json.dumps({**slot, "action": "propose", "resource_id": resource, "end": end})}

    monkeypatch.setattr(chat, "completion", mock_completion)


def ask(message=f"Стол {TEST_DAY} с 14 до 15", history=None, search_context=None):
    async def request():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=chat.app),
                                     base_url="http://chat") as client:
            return await client.post("/api/chat/suggestions", json={"message": message, "floor_id": 1,
                                                                    "history": history or [],
                                                                    "search_context": search_context})
    return asyncio.run(request())


@pytest.mark.parametrize("extra_end", [None, "15:00", "15:30"])
def test_real_mcp_is_read_only_until_confirmation(chat_env, monkeypatch, guests, db, extra_end):
    first, second = guests
    assert confirm(second, start="14:00", end="15:00").status_code == 201
    model(monkeypatch, extra_end=extra_end, chosen_index=0)
    result = ask()
    assert result.status_code == 200, result.text
    proposal = result.json()["proposal"]
    assert proposal["resource_id"] == "A-03"
    assert first.get("/bookings").json() == [] and active_count(db, "A-03") == 0
    assert confirm(first, resource=proposal["resource_id"], start=proposal["start"], end=proposal["end"]).status_code == 201


def test_conflicting_model_lookups_request_clarification(chat_env, monkeypatch):
    async def unexpected_lookup(*args):
        pytest.fail("Ambiguous requests should not reach MCP")

    model(monkeypatch, extra_end="15:30")
    monkeypatch.setattr(chat, "live_availability", unexpected_lookup)
    result = ask()
    assert result.status_code == 200
    assert result.json() == {"message": "Уточните один этаж, тип места и интервал, которые нужно проверить.",
                             "proposal": None, "search_context": None}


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
    async def clarify(client, messages, *, tools=False, with_tool_history=True):
        assert tools and messages[-1]["content"] == message
        return {"content": json.dumps({"action": "clarify", "missing": missing})}

    async def no_lookup(*args):
        pytest.fail("Clarification should not reach MCP")

    monkeypatch.setattr(chat, "completion", clarify)
    monkeypatch.setattr(chat, "live_availability", no_lookup)
    result = ask(message)
    assert result.status_code == 200
    assert result.json() == {"message": chat.CLARIFY[missing], "proposal": None, "search_context": None}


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


@pytest.mark.parametrize("template", ["забронируй на {} мне в тихой зоне одно место с 9 утра до 11 утра",
                                     "до одиннадцати утра, тихий стол на {}, начало в девять утра"])
def test_full_session_refines_suggestion_without_repeating_date_and_time(chat_env, monkeypatch, guests, db, template):
    initial = template.format(TEST_DAY)
    calls = []

    async def interpret(client, messages, *, tools=False, with_tool_history=True):
        if tools:
            if messages[-1]["content"].startswith("Новый запрос"):
                assert len(messages) == 2 and "Known search details: none" in messages[0]["content"]
                return {"content": json.dumps({"action": "clarify", "missing": "both"})}
            calls.append(messages.copy())
            return {"tool_calls": [{"id": "lookup", "type": "function", "function": {
                "name": "find_availability", "arguments": json.dumps({
                    "floor_id": 1, "date": TEST_DAY, "start": "09:00",
                    "end": "11:00", "kind": "desk", "zone": "Тихая зона",
                    "date_source": TEST_DAY, "start_source": "девять утра" if "девять" in template else "9 утра",
                    "end_source": "одиннадцати утра" if "одиннадцати" in template else "11 утра",
                }),
            }}]}
        found = json.loads(messages[-1]["content"])
        assert found["kind"] == "desk" and found["end"] == "11:00"
        assert found["resources"] and all(item["zone"] == "Тихая зона" for item in found["resources"])
        return {"content": json.dumps({"action": "propose", "resource_id": found["resources"][0]["id"],
                                       **{key: found[key] for key in ("floor_id", "date", "start", "end")}})}

    monkeypatch.setattr(chat, "completion", interpret)
    first = ask(initial)
    assert first.status_code == 200, first.text
    previous = first.json()
    history = [{"role": "user", "content": initial}, {"role": "assistant", "content": previous["message"]}]
    history += [{"role": "user", "content": "Ещё вариант"},
                {"role": "assistant", "content": previous["message"]}] * 5
    followup = ask("одно место в тихой зоне", history, previous["search_context"])
    assert followup.status_code == 200, followup.text
    assert followup.json()["proposal"] == previous["proposal"]
    assert calls[-1][1:-1] == history
    assert '"start":"09:00"' in calls[-1][0]["content"]
    assert guests[0].get("/bookings").json() == []
    assert ask("Новый запрос: переговорная", history, previous["search_context"]).json() == {
        "message": chat.CLARIFY["both"], "proposal": None, "search_context": None,
    }


@pytest.mark.parametrize(("day", "end", "missing"), [("2099-02-31", "15:00", "date"), (TEST_DAY, "13:00", "time")])
def test_model_slot_must_be_valid_before_mcp(chat_env, monkeypatch, day, end, missing):
    async def interpret(*args, **kwargs):
        return {"tool_calls": [{"id": "lookup", "type": "function", "function": {
            "name": "find_availability", "arguments": json.dumps({
                "floor_id": 1, "date": day, "start": "14:00", "end": end, "kind": "desk",
                "date_source": None, "start_source": None, "end_source": None,
            }),
        }}]}

    async def no_lookup(*args):
        pytest.fail("Invalid model parameters should not reach MCP")

    monkeypatch.setattr(chat, "completion", interpret)
    monkeypatch.setattr(chat, "live_availability", no_lookup)
    result = ask()
    assert result.status_code == 200
    assert result.json()["message"] == chat.CLARIFY[missing]


def test_model_cannot_substitute_office_hours_for_missing_interval(chat_env, monkeypatch):
    async def interpret(*args, **kwargs):
        return {"tool_calls": [{"id": "lookup", "type": "function", "function": {
            "name": "find_availability", "arguments": json.dumps({
                "floor_id": 1, "date": TEST_DAY, "start": "09:00", "end": "18:00", "kind": "desk",
                "date_source": "завтра", "start_source": "09:00", "end_source": "18:00",
            }),
        }}]}

    async def no_lookup(*args):
        pytest.fail("Guessed availability must not reach MCP")

    monkeypatch.setattr(chat, "completion", interpret)
    monkeypatch.setattr(chat, "live_availability", no_lookup)
    response = ask("Нужен стол в тихой зоне завтра")
    assert response.status_code == 200
    assert response.json()["message"] == chat.CLARIFY["time"]
    assert response.json()["proposal"] is None


@pytest.mark.parametrize("capacity", [4, 9])
def test_room_capacity_survives_time_clarification_and_typo(chat_env, monkeypatch, guests, db, capacity):
    first = f"заброринкуй на {TEST_DAY} на весь день {capacity} места"
    followup = "с 14 жо 15:30"

    async def interpret(client, messages, *, tools=False, with_tool_history=True):
        if tools and messages[-1]["content"] == first:
            return {"content": json.dumps({"action": "clarify", "missing": "time", "date": TEST_DAY,
                                           "date_source": TEST_DAY, "min_capacity": capacity,
                                           "capacity_source": f"{capacity} места"})}
        if tools:
            return {"tool_calls": [{"id": "lookup", "type": "function", "function": {
                "name": "find_availability", "arguments": json.dumps({
                    "floor_id": 1, "date": TEST_DAY, "start": "14:00", "end": "15:30", "kind": "desk",
                    "date_source": None, "start_source": "14", "end_source": "15:30", "min_capacity": 1,
                }),
            }}]}
        found = json.loads(messages[-1]["content"])
        assert found["kind"] == "room" and found["resources"][0]["id"] == "R-02"
        assert all(resource["capacity"] >= capacity for resource in found["resources"])
        return {"content": json.dumps({"action": "propose", "resource_id": "R-02",
                                       **{field: found[field] for field in ("floor_id", "date", "start", "end")}})}

    monkeypatch.setattr(chat, "completion", interpret)
    clarification = ask(first).json()
    assert clarification["proposal"] is None
    assert clarification["search_context"] == {"date": TEST_DAY, "min_capacity": capacity}
    history = [{"role": "user", "content": first}, {"role": "assistant", "content": clarification["message"]}]
    result = ask(followup, history, clarification["search_context"])
    assert result.status_code == 200, result.text
    reply = result.json()
    assert reply["search_context"]["min_capacity"] == capacity
    assert reply["search_context"]["end"] == "15:30"
    if capacity == 4:
        assert reply["proposal"]["resource_id"] == "R-02"
    else:
        assert reply["proposal"] is None and "переговорной для 9 человек" in reply["message"]
    assert guests[0].get("/bookings").json() == []


def test_open_zone_switches_from_group_to_single_desk(chat_env, monkeypatch, guests, db):
    message = "заброинируй за завтра открытую зону с 15 до 17"
    history = [{"role": "user", "content": "Нужна переговорная завтра с 14 до 15 на 4 места"},
               {"role": "assistant", "content": "Нашёл подходящий вариант: «Озеро», этаж 1."}]
    previous = {"floor_id": 1, "date": TEST_DAY, "start": "14:00", "end": "15:00",
                "kind": "room", "zone": None, "min_capacity": 4}

    async def interpret(client, messages, *, tools=False, with_tool_history=True):
        slot = {"floor_id": 1, "date": TEST_DAY, "start": "15:00", "end": "17:00"}
        if tools:
            assert messages[-1]["content"] == message
            return {"tool_calls": [{"id": "lookup", "type": "function", "function": {
                "name": "find_availability", "arguments": json.dumps({
                    **slot, "kind": "desk", "zone": "Открытая зона", "zone_source": "открытую зону",
                    "date_source": "за завтра", "start_source": "15", "end_source": "17",
                    "min_capacity": 4, "capacity_source": "4 места",
                }),
            }}]}
        found = json.loads(messages[-1]["content"])
        assert found["kind"] == "desk" and found["resources"]
        assert {resource["zone"] for resource in found["resources"]} == {"Открытая зона"}
        return {"content": json.dumps({**slot, "action": "propose", "resource_id": found["resources"][0]["id"]})}

    monkeypatch.setattr(chat, "completion", interpret)
    result = ask(message, history, previous)
    assert result.status_code == 200, result.text
    reply = result.json()
    assert reply["proposal"]["resource_id"] in {"A-01", "A-02", "A-03", "A-04"}
    assert reply["search_context"] == {**previous, "start": "15:00", "end": "17:00", "kind": "desk",
                                       "zone": "Открытая зона", "min_capacity": 1}
    assert guests[0].get("/bookings").json() == []


@pytest.mark.parametrize("ask_date_first", [False, True])
def test_today_takes_priority_over_previous_room_date(chat_env, monkeypatch, ask_date_first):
    freeze_clock(monkeypatch, chat, datetime.fromisoformat(f"{TEST_DAY}T12:00:00+03:00"))
    today = chat.datetime.now(chat.MOSCOW).date()
    tomorrow = (today + chat.timedelta(days=1)).isoformat()
    message = "заронируй на сегодня с 21 до 23 на 8 мест"
    history = [{"role": "user", "content": "Переговорная на завтра с 14 до 15 для 4 человек"},
               {"role": "assistant", "content": "Нашёл подходящий вариант: «Озеро», этаж 1."}]
    previous = {"floor_id": 1, "date": tomorrow, "start": "14:00", "end": "15:00",
                "kind": "room", "zone": None, "min_capacity": 4}
    slot = {"floor_id": 1, "date": today.isoformat(), "start": "21:00", "end": "23:00"}
    model_lookups = []

    async def interpret(client, messages, *, tools=False, with_tool_history=True):
        if tools:
            model_lookups.append(messages.copy())
            assert f"«на сегодня», which identifies {today}" in messages[0]["content"]
            if ask_date_first and len(model_lookups) == 1:
                return {"content": json.dumps({"action": "clarify", "missing": "date"})}
            return {"tool_calls": [{"id": "lookup", "type": "function", "function": {
                "name": "find_availability", "arguments": json.dumps({
                    **slot, "date": tomorrow, "kind": "room", "min_capacity": 8,
                    "date_source": "на завтра", "start_source": "с 21", "end_source": "до 23",
                    "capacity_source": "8 мест",
                }),
            }}]}
        available = json.loads(messages[-1]["content"])
        assert available["date"] == slot["date"] and available["resources"][0]["id"] == "R-03"
        return {"content": json.dumps({**slot, "action": "propose", "resource_id": "R-03"})}

    async def lookup(query):
        assert query.model_dump() == {**slot, "kind": "room"}
        return chat.Availability(**query.model_dump(), resources=[
            chat.FreeResource(id="R-03", name="Маяк", capacity=8, zone="Южное крыло"),
        ])

    monkeypatch.setattr(chat, "completion", interpret)
    monkeypatch.setattr(chat, "live_availability", lookup)
    response = ask(message, history, previous)
    assert response.status_code == 200, response.text
    assert response.json()["proposal"] == {**slot, "action": "propose", "resource_id": "R-03"}
    assert response.json()["search_context"]["min_capacity"] == 8
    assert len(model_lookups) == (2 if ask_date_first else 1)


@pytest.mark.parametrize("message", ["переговорную не на сегодня", "найди на сегодня или на завтра"])
def test_relative_date_hint_leaves_negation_and_alternatives_to_model(message):
    today = chat.datetime.now(chat.MOSCOW).date()
    assert chat.explicit_relative_date(message, today) is None


def test_chat_rejects_started_slot_before_availability(chat_env, monkeypatch):
    freeze_clock(monkeypatch, chat, datetime.fromisoformat(f"{TEST_DAY}T10:15:00+03:00"))

    async def interpret(*args, **kwargs):
        return {"tool_calls": [{"id": "lookup", "type": "function", "function": {
            "name": "find_availability", "arguments": json.dumps({
                "floor_id": 1, "date": TEST_DAY, "start": "10:00", "end": "11:00", "kind": "desk",
                "zone": "Тихая зона", "date_source": "на сегодня", "start_source": "с 10", "end_source": "до 11",
            }),
        }}]}

    async def no_lookup(*args):
        pytest.fail("Past intervals should not reach MCP")

    monkeypatch.setattr(chat, "completion", interpret)
    monkeypatch.setattr(chat, "live_availability", no_lookup)
    response = ask("забронируй на сегодня с 10 до 11 стол в тихой зоне")
    assert response.status_code == 200
    assert response.json()["proposal"] is None
    assert "уже прошло" in response.json()["message"]


def test_changes_date_below_room_offer_without_reasking_type(chat_env, monkeypatch, guests):
    first = "13 декабря, 21:00–23:00 МСК, на 8 человек"
    second = "15 декабря, 21:00–23:00 МСК, на 8 человек"
    second_attempts = 0

    async def interpret(client, messages, *, tools=False, with_tool_history=True):
        nonlocal second_attempts
        if tools:
            latest = next(message["content"] for message in reversed(messages) if message["role"] == "user")
            if latest == second:
                second_attempts += 1
                if second_attempts == 1:
                    return {"content": json.dumps({"action": "clarify", "missing": "request"})}
                assert "one meeting room for 8 people" in messages[-1]["content"]
            day = 15 if latest == second else 13
            return {"tool_calls": [{"id": "lookup", "type": "function", "function": {
                "name": "find_availability", "arguments": json.dumps({
                    "floor_id": 1, "date": f"2099-12-{day}", "start": "21:00", "end": "23:00",
                    "kind": "room", "date_source": f"{day} декабря", "start_source": "21:00", "end_source": "23:00",
                    "min_capacity": 8, "capacity_source": "8 человек",
                }),
            }}]}
        found = json.loads(messages[-1]["content"])
        assert found["kind"] == "room" and [resource["id"] for resource in found["resources"]] == ["R-03"]
        return {"content": json.dumps({"action": "propose", "resource_id": "R-03",
                                       **{field: found[field] for field in ("floor_id", "date", "start", "end")}})}

    monkeypatch.setattr(chat, "completion", interpret)
    initial = ask(first).json()
    assert initial["proposal"]["date"] == "2099-12-13"
    history = [{"role": "user", "content": first}, {"role": "assistant", "content": initial["message"]}]
    response = ask(second, history, initial["search_context"])
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["proposal"] == {**initial["proposal"], "date": "2099-12-15"}
    assert second_attempts == 2
    assert guests[0].get("/bookings").json() == []
