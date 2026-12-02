"""e2e/spec/petstore.tsp: replies with headers, polymorphism, envelopes, uploads, files and server-sent events."""

from __future__ import annotations

import asyncio
import datetime

import pytest
from conftest import async_http_client, http_client
from petstore.client import AsyncClient, Client
from petstore.models import (
    AccessoryCollar,
    AccessoryTag,
    ApiError as ApiErrorModel,
    Ball,
    Collar,
    FileReceipt,
    NotFound,
    Page,
    Pet,
    PhotoUpload,
    Rope,
    Species,
    UploadReceipt,
)
from petstore.models.api import ApiError, File, Reply, SseEvent

UTC = datetime.timezone.utc
REX = Pet(id=1, name="Rex", species=Species.DOG, tags=["a"], born_at=datetime.datetime(2020, 1, 1, tzinfo=UTC))


class Pets:
    def list(self, ctx, limit=None, tags=None, species=None, born_after=None):
        if limit == 0:
            raise ApiError(400, ApiErrorModel(code="limit", message="zero"))
        return [REX.model_copy(update={"tags": tags or [], "species": species or REX.species})][: limit or 1]

    def get(self, ctx, pet_id, trace=None):
        if pet_id == 404:
            raise ApiError(body=NotFound(message="nope"))
        return REX.model_copy(update={"id": pet_id, "name": trace or REX.name})

    def create(self, ctx, pet):
        if pet.id == 0:
            return Reply(pet, 200)
        return Reply(pet, 201, {"location": f"/pets/{pet.id}"})

    def remove(self, ctx, pet_id):
        return None

    def latest(self, ctx, dates):
        return max(dates)


class Toys:
    received: list = []

    def list(self, ctx):
        return [Ball(name="b", diameter=1.5), Rope(name="r", length=3)]

    def add(self, ctx, toy):
        Toys.received.append(toy)


class Accessories:
    def page(self, ctx, offset=None):
        return Page(items=[AccessoryCollar(size=3), AccessoryTag(text="hi")], total=2)

    def add(self, ctx, accessory):
        assert isinstance(accessory, AccessoryCollar)


def receipt(form: PhotoUpload) -> UploadReceipt:
    files = [form.photo, *(form.extras or [])]
    return UploadReceipt(
        caption=form.caption,
        rating=form.rating,
        pet_name=form.pet.name,
        files=[f"{f.filename}:{f.content_type}:{f.text}" for f in files],
    )


class Uploads:
    def buffered(self, ctx, body):
        return receipt(body)

    streaming = raw = buffered

    def file(self, ctx, file):
        return FileReceipt(filename=file.filename, content_type=file.content_type, text=file.text)

    file_stream = file


class Feed:
    def watch(self, ctx, fail=None, endless=None):
        if fail == 404:
            raise ApiError(body=NotFound(message="no feed"))
        if endless:
            # Drops the connection after each event until the client resumes with Last-Event-ID 2.
            if ctx.last_event_id == "2":
                yield SseEvent("[done]")
            else:
                yield SseEvent(int(ctx.last_event_id or 0) + 1, "count", id=str(int(ctx.last_event_id or 0) + 1), retry=10)
            return
        yield SseEvent(REX, "added", id="1")
        yield SseEvent("two\nlines", "note")
        yield SseEvent(7, "count", retry=500)
        yield SseEvent(datetime.datetime(2024, 1, 1, tzinfo=UTC), "seen")
        yield SseEvent("[done]")
        yield SseEvent("never sent", "note")

    def watch_plugin(self, ctx, filter):
        yield SseEvent(REX.model_copy(update={"species": filter.species or Species.CAT}), "added")
        yield "[done]"

    def raw(self, ctx, count):
        for i in range(count):
            yield SseEvent(f"message {i}", id=str(i))


SERVICES = {"pets": Pets(), "toys": Toys(), "accessories": Accessories(), "uploads": Uploads(), "feed": Feed()}


def test_pets(kind: str) -> None:
    with Client("http://test", http_client=http_client(kind, "petstore", SERVICES)) as client:
        [pet] = client.pets.list(limit=1, tags=["x", "y"], species=Species.BIRD, born_after=datetime.datetime(2000, 1, 1, tzinfo=UTC))
        assert pet.tags == ["x", "y"] and pet.species is Species.BIRD
        with pytest.raises(ApiError) as error:
            client.pets.list(limit=0)
        assert error.value.status == 400 and error.value.body == ApiErrorModel(code="limit", message="zero")
        assert client.pets.get(5, trace="traced").name == "traced"
        with pytest.raises(ApiError) as missing:
            client.pets.get(404)
        assert missing.value.status == 404 and isinstance(missing.value.body, NotFound)
        created = client.pets.create(REX)
        assert created.status == 201 and created.headers["location"] == "/pets/1" and created.body == REX
        assert client.pets.create(REX.model_copy(update={"id": 0})).status == 200
        assert client.pets.remove(1) is None
        dates = [datetime.datetime(2021, 1, 1, tzinfo=UTC), datetime.datetime(2023, 1, 1, tzinfo=UTC)]
        assert client.pets.latest(dates) == dates[1]


def test_toys_and_accessories(kind: str) -> None:
    with Client("http://test", http_client=http_client(kind, "petstore", SERVICES)) as client:
        ball, rope = client.toys.list()
        assert isinstance(ball, Ball) and isinstance(rope, Rope) and rope.length == 3
        client.toys.add(Rope(name="r", length=1))
        assert isinstance(Toys.received[-1], Rope)
        page = client.accessories.page(offset=0)
        assert isinstance(page.items[0], AccessoryCollar) and isinstance(page.items[1], AccessoryTag)
        assert isinstance(page.items[0], Collar)
        client.accessories.add(AccessoryCollar(size=1))


@pytest.mark.parametrize("operation", ["buffered", "streaming", "raw"])
def test_uploads(kind: str, operation: str) -> None:
    with Client("http://test", http_client=http_client(kind, "petstore", SERVICES)) as client:
        form = PhotoUpload(
            caption="hello",
            rating=4,
            pet=REX,
            photo=File(b"photo", "rex.png", "image/png"),
            extras=[File(b"one", "1.txt", "text/plain"), File(b"two", None, None)],
        )
        result = getattr(client.uploads, operation)(form)
        assert result.caption == "hello" and result.rating == 4 and result.pet_name == "Rex"
        assert result.files == ["rex.png:image/png:photo", "1.txt:text/plain:one", "None:application/octet-stream:two"]
        minimal = getattr(client.uploads, operation)(PhotoUpload(caption="c", pet=REX, photo=File(b"p")))
        assert minimal.rating is None and len(minimal.files) == 1


def test_files(kind: str) -> None:
    with Client("http://test", http_client=http_client(kind, "petstore", SERVICES)) as client:
        receipt_ = client.uploads.file(File(b"hello", "hello.txt", "text/plain"))
        assert receipt_ == FileReceipt(filename="hello.txt", content_type="text/plain", text="hello")
        assert client.uploads.file_stream(File(b"x")).text == "x"


def test_server_sent_events(kind: str) -> None:
    with Client("http://test", http_client=http_client(kind, "petstore", SERVICES)) as client:
        with client.feed.watch() as stream:
            events = list(stream)
        assert [e.event for e in events] == ["added", "note", "count", "seen", "message"]
        assert events[0].data == REX and events[0].id == "1"
        assert events[1].data == "two\nlines"
        assert events[2].data == 7 and events[2].retry == 500
        assert events[3].data == datetime.datetime(2024, 1, 1, tzinfo=UTC)
        assert events[4].data == "[done]"
        with pytest.raises(ApiError) as missing:
            client.feed.watch(fail=404)
        assert missing.value.status == 404 and missing.value.body == NotFound(message="no feed")
        plugin = list(client.feed.watch_plugin(__import__("petstore.models", fromlist=["FeedFilter"]).FeedFilter(species=Species.BIRD)))
        assert plugin[0].data.species is Species.BIRD
        raw = list(client.feed.raw(3))
        assert [(e.data, e.id) for e in raw] == [("message 0", "0"), ("message 1", "1"), ("message 2", "2")]


def test_async_streams() -> None:
    async def run() -> None:
        async with AsyncClient("http://test", http_client=async_http_client("petstore", SERVICES)) as client:
            stream = await client.feed.watch()
            names = [event.event async for event in stream]
            assert names == ["added", "note", "count", "seen", "message"]
            receipt_ = await client.uploads.buffered(PhotoUpload(caption="a", pet=REX, photo=File(b"p", "p.bin")))
            assert receipt_.files == ["p.bin:application/octet-stream:p"]

    asyncio.run(run())


def test_sse_reconnect(kind: str) -> None:
    from petstore.models.api import SseReconnect

    reconnect = SseReconnect(max_attempts=3, delay=0.01)
    with Client("http://test", http_client=http_client(kind, "petstore", SERVICES), sse_reconnect=reconnect) as client:
        events = list(client.feed.watch(endless=True))
        assert [(e.event, e.data) for e in events] == [("count", 1), ("count", 2), ("message", "[done]")]
