"""Regression checks of emitter fixes (run by packages/python/test/fixes.test.ts)."""

from __future__ import annotations

import datetime
import inspect
import json

import httpx
import pydantic
from app.client import Client
from app.server import PetsService, Pets2Service
from app.models import A, U, UFish, Clash, Enc, Holder, Json, Shadow, When


def rejects(model: type, data: str) -> None:
    try:
        model.model_validate_json(data)
    except pydantic.ValidationError:
        return
    raise AssertionError(f"{model.__name__} accepted {data}")


seen: list[str] = []
client = Client("http://x", headers={"h": "1"}, http_client=httpx.Client(transport=httpx.MockTransport(lambda r: seen.append(str(r.url)) or httpx.Response(200, json={"v": "ok"}))))
client.pets.list()
client.pets2.list()
assert seen == ["http://x/v1/pets", "http://x/v2/pets"], seen
assert PetsService is not Pets2Service
assert "headers2" in inspect.signature(Client.__init__).parameters

utc = datetime.timezone.utc
when = When(at=datetime.datetime(2024, 1, 1, 12, tzinfo=datetime.timezone(datetime.timedelta(hours=2))), off=datetime.datetime(2024, 1, 1, tzinfo=utc), d=datetime.timedelta(0))
assert json.loads(when.model_dump_json())["at"] == "2024-01-01T10:00:00Z", when.model_dump_json()
rejects(When, '{"at":"2024-01-01T12:00:00","off":"2024-01-01T00:00:00Z","d":"PT0S"}')
rejects(When, '{"at":"2024-01-01T12:00:00Z","off":"2024-01-01","d":"PT0S"}')
try:
    When(at=datetime.datetime(2024, 1, 1), off=datetime.datetime(2024, 1, 1, tzinfo=utc), d=datetime.timedelta(0))
    raise AssertionError("accepted a naive datetime")
except pydantic.ValidationError:
    pass

shadow = Shadow.model_validate_json('{"str":"s","int":1}')
assert shadow.str_ == "s" and shadow.int_ == 1 and json.loads(shadow.model_dump_json()) == {"str": "s", "int": 1}

holder = Holder.model_validate({"j": [1, {"a": ["x", True]}], "a": ["s", [3, ["t"]]]})
assert json.loads(holder.model_dump_json()) == {"j": [1, {"a": ["x", True]}], "a": ["s", [3, ["t"]]]}
assert pydantic.TypeAdapter(Json).validate_python([1, [2]]) == [1, [2]]
assert pydantic.TypeAdapter(A).validate_python(3) == 3

assert Enc.model_validate_json('{"a":"127","b":"4294967295","c":1,"d":"1"}').a == 127
rejects(Enc, '{"a":"99999","b":"1","c":1,"d":"1"}')
rejects(Enc, '{"a":"1","b":"-5","c":1,"d":"1"}')

assert isinstance(pydantic.TypeAdapter(U).validate_python({"kind": "fish", "sub": "shark"}), UFish)

rejects(Clash, '{"foo_bar":"x"}')
clash = Clash.model_validate_json('{"fooBar":"a","foo_bar":"b"}')
assert json.loads(clash.model_dump_json()) == {"fooBar": "a", "foo_bar": "b"}
print("PASS")
