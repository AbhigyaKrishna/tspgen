"""e2e/spec/raw-streams.tsp with features.raw-streams: byte and text chunk streams both ways."""

from __future__ import annotations

from conftest import http_client
from raw.client import Client
from raw.models.api import Reply, SseEvent


class Streams:
    def binary(self, ctx):
        return iter([b"\x00\x01", b"\x02"])

    def endless(self, ctx):
        def forever():
            while True:
                yield b"x"

        return forever()

    def text(self, ctx):
        return iter(["héllo ", "wörld"])

    utf16 = text

    def upload(self, ctx, body):
        return sum(len(chunk) for chunk in body)

    def upload_text(self, ctx, body):
        return len("".join(body))

    upload_utf16 = upload_text

    def with_headers(self, ctx, empty=None):
        return Reply(None, 204) if empty else Reply(iter([b"meta"]), 206, {"trace": "r"})

    def events(self, ctx, message):
        return iter([SseEvent(message.prefix + "1"), SseEvent(message.prefix + "2")])


class AsyncStreams(Streams):
    """FastAPI passes streamed request bodies as async iterators."""

    async def upload(self, ctx, body):
        return sum([len(chunk) async for chunk in body])

    async def upload_text(self, ctx, body):
        return len("".join([chunk async for chunk in body]))


def test_raw_streams(kind: str) -> None:
    from raw.models import Message

    service = AsyncStreams() if kind == "fastapi" else Streams()
    with Client("http://test", http_client=http_client(kind, "raw", {"streams": service})) as client:
        assert b"".join(client.streams.binary()) == b"\x00\x01\x02"
        assert "".join(client.streams.text()) == "héllo wörld"
        with client.streams.endless() as endless:
            assert next(endless) and next(endless)
        assert client.streams.upload([b"ab", b"cde"]) == 5
        assert client.streams.upload_text(["ab", "ç"]) == 3
        reply = client.streams.with_headers()
        assert reply.status == 206 and reply.headers["trace"] == "r" and b"".join(reply.body) == b"meta"
        assert client.streams.with_headers(empty=True).status == 204
        assert [e.data for e in client.streams.events(Message(prefix="p"))] == ["p1", "p2"]
