from datetime import date, datetime, time
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, model_validator
from typing_extensions import Self

MOSCOW = ZoneInfo("Europe/Moscow")


class Interval(BaseModel):
    model_config = ConfigDict(extra="forbid")
    date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    start: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    end: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")

    @property
    def bounds(self) -> tuple[datetime, datetime]:
        day = date.fromisoformat(self.date)
        return (datetime.combine(day, time.fromisoformat(self.start), MOSCOW),
                datetime.combine(day, time.fromisoformat(self.end), MOSCOW))

    @model_validator(mode="after")
    def time_order(self) -> Self:
        start, end = self.bounds
        if start >= end:
            raise ValueError("start must be earlier than end")
        return self


class Search(Interval):
    floor_id: int = Field(gt=0, le=32767)


class Confirmation(Interval):
    resource_id: str = Field(min_length=1, max_length=24)


class FreeResource(BaseModel):
    id: str
    name: str
    capacity: int
    zone: str


class Availability(Search):
    kind: Literal["desk", "room"]
    resources: list[FreeResource]


def booking_json(row):
    start = row["starts_at"].astimezone(MOSCOW)
    end = row["ends_at"].astimezone(MOSCOW)
    return {
        "id": row["id"], "resource_id": row["resource_id"], "name": row["name"],
        "kind": row["kind"], "floor_id": row["floor_id"], "date": start.date().isoformat(),
        "start": start.strftime("%H:%M"), "end": end.strftime("%H:%M"),
        "status": "cancelled" if row["cancelled_at"] else "active",
    }
