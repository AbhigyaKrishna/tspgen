"""Runtime hardening checks on a generated API (run by packages/python/test/emitter.test.ts)."""

from __future__ import annotations

import decimal
import time

import pydantic
from app.models import _runtime as rt
from app.models import api, operations as ops
from app.models.models import Thing


def rejects(callable_, *args):
    try:
        callable_(*args)
    except ValueError:
        return True
    return False


events = api.Body("sse", "text/event-stream", lambda: str, events=api.Events((("thing", "json", lambda: Thing, False), ("note", "text", lambda: str, False))))
frame = b"".join(events.encode_stream([api.SseEvent('hi\r\revent: thing\rdata: {"name":"forged"}\r', "note"), api.SseEvent("x", "note\revent: thing", id="1\r\ndata: z")]))
decoded = list(events.decode_stream([frame]))
assert [(e.event, e.data) for e in decoded] == [("note", 'hi\n\nevent: thing\ndata: {"name":"forged"}\n'), ("noteevent: thing", "x")], decoded
assert decoded[1].id == "1data: z", decoded[1].id

retry = list(events.decode_stream([("retry: " + chr(178) + "\nevent: note\ndata: x\n\nretry: 5\nevent: note\ndata: y\n\n").encode()]))
assert [(e.data, e.retry) for e in retry] == [("x", None), ("y", 5)], retry

for payload in ({"name": "a", "ts": 1e20}, {"name": "a", "dur": 10**15}, {"name": "a", "ts": "1" * 400}):
    assert rejects(Thing.model_validate, payload), payload
assert rejects(rt.validate_json, Thing, b'{"name":"a","dur":1000000000000000}')

deep = "[" * 100000 + "]" * 100000
for tail in ('"id 12345678901234567890"', "12345678901234567890"):
    assert rejects(rt.validate_json, Thing, ('{"name":"a","x":%s,"y":%s}' % (deep, tail)).encode())
assert rt.validate_json(pydantic.TypeAdapter(list), b'["a\\"b", 12345678901234567890.5]') == ['a"b', decimal.Decimal("12345678901234567890.5")]

lines = api._Lines()
found: list[str] = []
for chunk in (b"a\r", b"\nb\r", b"c\n", b"\r", b"\r", b"d", b"e"):
    found += lines.feed(chunk)
assert found + lines.end() == ["a", "b", "c", "", "", "de"], found
started = time.perf_counter()
assert list(ops.THINGS_INGEST.body.decode_stream(iter([b'{"name":"', *([b"a" * 65536] * 128), b'"}\n']))) [0].name == "a" * 65536 * 128
assert time.perf_counter() - started < 5
assert rejects(lambda: list(api._Lines(1000).feed(b"a" * 1001)))
bounded = api._Lines(1000)
assert rejects(lambda: [bounded.feed(b"a" * 600) for _ in range(2)])
sse = api._SseParser()
assert rejects(lambda: [sse.line("data: " + "a" * 1024 * 1024) for _ in range(17)])

param = ops.THINGS_QUERY.param("d")
assert param.format(decimal.Decimal("12345678901234567890.123456789")) == ["12345678901234567890.123456789"]
assert param.format(decimal.Decimal("0.1000000000000000000001")) == ["0.1000000000000000000001"]
assert param.to_text(decimal.Decimal("0.1000000000000000000001")) == "0.1000000000000000000001"

assert [ops.THINGS_BY_ID.url_path({"id": v}) for v in ("..", ".", "a.b", "...")] == ["/t/p/%2E%2E", "/t/p/%2E", "/t/p/a.b", "/t/p/..."]

marker = Thing(name="tspgen-exact-number-5c1e9a:1")
assert ops.THINGS_CREATE.body.decode(ops.THINGS_CREATE.body.to_json(marker)) == marker

raw = pydantic.TypeAdapter(rt.Base64UrlBytes)
for invalid in ("!!!!", "a b c d", "YWJj*", "+/+/"):
    assert rejects(raw.validate_python, invalid), invalid
assert [raw.validate_python(v) for v in ("YWJj", "YWI", "YWI=", "-_-_")] == [b"abc", b"ab", b"ab", b"\xfb\xff\xbf"]
print("PASS")
