"""e2e/spec/contracts.tsp: encodings, structured parameters, tuple/mixed/repeated multipart, JSON Lines, mixed
streams, files, multipart responses, tuples and envelopes."""

from __future__ import annotations

import asyncio
import datetime
import decimal

import pytest
from conftest import async_http_client, http_client
from contracts.client import AsyncClient, Client
from contracts.models import (
    Bundle,
    Code,
    ContractsOperationsUploadMixedMultipart as MixedUpload,
    ContractsOperationsUploadRepeatedMultipart as RepeatedUpload,
    ContractsOperationsUploadTupleMultipart as TupleUpload,
    EncodedValues,
    Geometry,
    MixedBundleResponseMultipart as MixedBundle,
    OpenModel,
    Pet,
    Probe,
    StreamInput,
    WireEnvelopePet,
)
from contracts.models.api import ApiError, File, Reply, SseEvent

UTC = datetime.timezone.utc


class Operations:
    def socket(self, ctx, websocket):
        raise NotImplementedError

    checked_socket = socket

    def checked(self, ctx, ratio, mode):
        return f"{ratio}:{mode}"

    def checked_body(self, ctx, value):
        return value.upper()

    def encoded(self, ctx, epoch, date):
        return EncodedValues(
            date=date, epoch=epoch, reset=epoch, values=[datetime.timedelta(seconds=1.5)],
            elapsed=datetime.timedelta(milliseconds=250), standard=epoch,
        )

    def delimited(self, ctx, tags):
        return list(reversed(tags))

    def upload_tuple(self, ctx, body):
        return f"{body.item1}:{body.item2.filename}:{body.item2.text}"

    def stream_upload(self, ctx, body):
        return len(body.label)

    def upload_mixed(self, ctx, body):
        return f"{body.item1.name}:{body.item2.text}"

    def upload_repeated(self, ctx, body):
        return "|".join([body.item1, *body.item2])

    def lines(self, ctx):
        return iter([Pet(name="a"), Pet(name="b")])

    def lines_metadata(self, ctx, empty=None):
        if empty:
            return Reply(None, 204)
        return Reply(iter([Pet(name="m")]), 201, {"trace": "t"})

    def events_metadata(self, ctx):
        return Reply(iter([SseEvent("hello")]), 202, {"trace": "e"})

    def updates(self, ctx):
        return Reply(iter([SseEvent(Pet(name="u"), "added"), "done", SseEvent(Pet(name="late"), "added")]), 201, {"trace": "u"})

    def mixed_stream(self, ctx, jsonl):
        if jsonl:
            return Reply(iter([Pet(name="j")]), 200, {"content-type": "application/jsonl"})
        return Reply(iter([SseEvent("s")]), 200, {"content-type": "text/event-stream"})

    def ingest(self, ctx, body):
        return sum(1 for _ in body)

    def download(self, ctx):
        return File(b"bytes!", "data.bin", "application/octet-stream")

    def bundle(self, ctx):
        return Bundle(caption="c", pet=Pet(name="p"), photo=File(b"img", "i.png", "image/png"))

    def bundle_error(self, ctx):
        raise ApiError(404, Bundle(caption="missing", pet=Pet(name="x"), photo=File(b"")))

    def mixed_bundle(self, ctx):
        return MixedBundle(item1=Pet(name="mb"), item2=File(b"f"))

    def probe(self, ctx, filter, code):
        return Probe(filter=filter, code=code)

    def open(self, ctx, body):
        return body

    def tuple(self, ctx, body):
        return body

    def envelope(self, ctx, body):
        return body


class AsyncOperations(Operations):
    async def ingest(self, ctx, body):
        count = 0
        async for _ in body:
            count += 1
        return count


class Secured:
    def mixed(self, ctx):
        return None

    optional = mixed


def services(kind):
    return {"operations": Operations() if kind == "django" else AsyncOperations(), "secured": Secured()}


def test_parameters_and_bodies(kind: str) -> None:
    with Client("http://test", http_client=http_client(kind, "contracts", services(kind))) as client:
        assert client.operations.checked(0.5, "strict") == "0.5:strict"
        with pytest.raises(ApiError) as invalid:
            client.operations.checked.__wrapped__ if False else client._transport.send(
                __import__("contracts.models.operations", fromlist=["x"]).OPERATIONS_CHECKED, {"ratio": -1, "mode": "strict"}
            )
        assert invalid.value.status in (400, 422)
        assert client.operations.checked_body("ab") == "AB"
        epoch = datetime.datetime(2024, 5, 6, 7, 8, 9, tzinfo=UTC)
        encoded = client.operations.encoded(epoch, epoch)
        assert encoded.epoch == epoch and encoded.date == epoch and encoded.elapsed == datetime.timedelta(milliseconds=250)
        assert encoded.model_dump(mode="json")["epoch"] == int(epoch.timestamp())
        assert client.operations.delimited(["a", "b", "c"]) == ["c", "b", "a"]
        assert client.operations.probe({"a": "1", "b": "x y"}, Code.FAILED) == Probe(filter={"a": "1", "b": "x y"}, code=Code.FAILED)
        open_ = OpenModel.model_validate({"display_name": "n", "extra": [1, {"x": None}]})
        assert client.operations.open(open_).model_extra == {"extra": [1, {"x": None}]}
        geometry = Geometry(point=(1.5, -2.0), metadata=("m", 3, True))
        assert client.operations.tuple(geometry) == geometry
        assert geometry.model_dump(mode="json") == {"point": [1.5, -2.0], "metadata": ["m", 3, True]}
        envelope = client.operations.envelope(WireEnvelopePet(payload=Pet(name="e")))
        assert isinstance(envelope, WireEnvelopePet) and envelope.payload.name == "e"


def test_multipart(kind: str) -> None:
    with Client("http://test", http_client=http_client(kind, "contracts", services(kind))) as client:
        assert client.operations.upload_tuple(TupleUpload(item1="cap", item2=File(b"img", "i.png"))) == "cap:i.png:img"
        assert client.operations.stream_upload(StreamInput(label="four")) == 4
        assert client.operations.upload_mixed(MixedUpload(item1=Pet(name="p"), item2=File(b"f"))) == "p:f"
        assert client.operations.upload_repeated(RepeatedUpload(item1="a", item2=["b", "c"])) == "a|b|c"
        bundle = client.operations.bundle()
        assert bundle.caption == "c" and bundle.pet == Pet(name="p") and bundle.photo.filename == "i.png" and bundle.photo.content == b"img"
        with pytest.raises(ApiError) as missing:
            client.operations.bundle_error()
        assert missing.value.status == 404 and missing.value.body.caption == "missing"
        mixed = client.operations.mixed_bundle()
        assert mixed.item1 == Pet(name="mb") and mixed.item2.content == b"f"
        download = client.operations.download()
        assert download.content == b"bytes!" and download.filename == "data.bin"


def test_streams(kind: str) -> None:
    with Client("http://test", http_client=http_client(kind, "contracts", services(kind))) as client:
        assert list(client.operations.lines()) == [Pet(name="a"), Pet(name="b")]
        reply = client.operations.lines_metadata()
        assert reply.status == 201 and reply.headers["trace"] == "t" and list(reply.body) == [Pet(name="m")]
        empty = client.operations.lines_metadata(empty=True)
        assert empty.status == 204 and empty.body is None
        stream = client.operations.events_metadata()
        assert stream.status == 202 and stream.headers["trace"] == "e" and [e.data for e in stream] == ["hello"]
        updates = client.operations.updates()
        assert updates.headers["trace"] == "u"
        assert [(e.event, e.data) for e in updates] == [("added", Pet(name="u")), ("finished", "done")]
        assert list(client.operations.mixed_stream(True).body) == [Pet(name="j")]
        assert [e.data for e in client.operations.mixed_stream(False).body] == ["s"]
        # A generator travels chunked; WSGI servers without wsgi.input_terminated (httpx's test transport) need a sized body.
        pets = (Pet(name=str(i)) for i in range(5))
        assert client.operations.ingest(pets if kind == "fastapi" else list(pets)) == 5


def test_async_streams() -> None:
    async def run() -> None:
        async with AsyncClient("http://test", http_client=async_http_client("contracts", services("fastapi"))) as client:
            lines = await client.operations.lines()
            assert [pet async for pet in lines] == [Pet(name="a"), Pet(name="b")]

            async def pets():
                for i in range(3):
                    yield Pet(name=str(i))

            assert await client.operations.ingest(pets()) == 3

    asyncio.run(run())


def test_secured_alternatives(kind: str) -> None:
    from contracts.models.api import Authenticator

    class Auth(Authenticator):
        def authenticate(self, scheme, credential, ctx):
            return {"bearer": "token", "apiKey": "key", "basic": ("u", "p")}.get(scheme.kind) == credential or None

    http = http_client(kind, "contracts", services(kind), authenticator=Auth())
    assert Client("http://test", http_client=http, basic_auth=("u", "p")).secured.mixed() is None
    assert Client("http://test", http_client=http, bearer_auth="token", contracts_key="key").secured.mixed() is None
    with pytest.raises(ApiError):
        Client("http://test", http_client=http, bearer_auth="token").secured.mixed()
    assert Client("http://test", http_client=http).secured.optional() is None
