"""Round trip of e2e/spec/features.tsp: generated client → generated server (argv[1]: fastapi | django)."""

from __future__ import annotations

import datetime
import decimal
import sys

from harness import async_client, run_async, sync_client

from app.client import AsyncClient, Client
from app.models import Ball, Binding, Kite, NotFound, Page, Pet, Species, Tags
from app.models.api import ApiError

KIND = sys.argv[1]
UTC = datetime.timezone.utc
PET = Pet(id=1, name="Rex", species=Species.BIRD, born_at=datetime.datetime(2024, 1, 2, 3, 4, 5, tzinfo=UTC), note=None, price=decimal.Decimal("2.5"))


class Pets:
    def list(self, ctx, limit=None):
        return Page[Pet](items=[PET] * (limit or 1), total=limit or 1)

    def read(self, ctx, id):
        if id == 404:
            raise ApiError(body=NotFound(message="missing"))
        return PET.model_copy(update={"id": id})

    def create(self, ctx, pet):
        return pet

    def remove(self, ctx, id):
        if id == 404:
            raise ApiError(404, NotFound(message="gone"))

    def lookup(self, ctx, name, active=None, trace=None):
        return Binding(name=name, active=active, trace=trace)

    def labels(self, ctx, labels):
        return [label.upper() for label in labels]

    def fail(self, ctx):
        raise RuntimeError("boom")


class Toys:
    def echo(self, ctx, toy):
        return toy


class Tagging:
    def echo(self, ctx, tags, sort=None):
        return Tags.model_validate({**tags.model_dump(), "sort": repr(sort)})


SERVICES = {"pets": Pets(), "toys": Toys(), "tagging": Tagging()}


def check(client: Client) -> None:
    page = client.pets.list(limit=2)
    assert page.total == 2 and page.items[0].species is Species.BIRD, page
    assert page.items[0].price == decimal.Decimal("2.5")
    assert client.pets.read(7).id == 7
    try:
        client.pets.read(404)
        raise AssertionError("expected 404")
    except ApiError as error:
        assert error.status == 404 and error.body == NotFound(message="missing"), (error.status, error.body)
    assert client.pets.create(PET) == PET
    assert client.pets.remove(3) is None
    try:
        client.pets.remove(404)
        raise AssertionError("expected 404")
    except ApiError as error:
        assert error.status == 404 and error.body == NotFound(message="gone")
    binding = client.pets.lookup("a b?c", active=True, trace="t-1")
    assert binding == Binding(name="a b?c", active=True, trace="t-1"), binding
    assert client.pets.lookup("plain") == Binding(name="plain")
    assert client.pets.labels(["x", "y"]) == ["X", "Y"]
    kite = client.toys.echo(Kite(label="kk", length=2.5))
    assert isinstance(kite, Kite) and kite.length == 2.5, kite
    ball = client.toys.echo(Ball(label="bb"))
    assert isinstance(ball, Ball) and ball.bounce == 3, ball
    tags = client.tagging.echo(Tags.model_validate({"pet": "p", "color": "red"}), sort=5)
    assert tags.model_extra == {"color": "red", "sort": "5"}, tags.model_extra
    tags = client.tagging.echo(Tags(pet="p"), sort="newest")
    assert tags.model_extra == {"sort": "'newest'"}, tags.model_extra
    for bad in (lambda: client.pets.read(0), lambda: client.toys.echo(Ball.model_construct(label="b"))):
        try:
            bad()
            raise AssertionError("expected a validation error")
        except ApiError as error:
            assert error.status in (400, 422), error.status
    try:
        client.pets.fail()
        raise AssertionError("expected 500")
    except ApiError as error:
        assert error.status == 500, error.status


async def check_async() -> None:
    async with AsyncClient("http://test", http_client=async_client("app.server", SERVICES)) as client:
        page = await client.pets.list(limit=3)
        assert page.total == 3
        try:
            await client.pets.read(404)
            raise AssertionError("expected 404")
        except ApiError as error:
            assert error.status == 404
        assert isinstance(await client.toys.echo(Kite(label="kk", length=1)), Kite)


with Client("http://test", http_client=sync_client(KIND, "app.server", SERVICES)) as client:
    check(client)
if KIND == "fastapi":
    run_async(check_async())
print("PASS")
