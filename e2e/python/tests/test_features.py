"""e2e/spec/features.tsp: the shared feature contract."""

from __future__ import annotations

import asyncio
import datetime
import decimal

import pytest
from conftest import async_http_client, http_client
from features.client import AsyncClient, Client
from features.models import Ball, Binding, Kite, NotFound, Page, Pet, Species, Tags
from features.models.api import ApiError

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


def test_round_trip(kind: str) -> None:
    with Client("http://test", http_client=http_client(kind, "features", SERVICES)) as client:
        page = client.pets.list(limit=2)
        assert page.total == 2 and page.items[0].species is Species.BIRD
        assert page.items[0].price == decimal.Decimal("2.5")
        assert client.pets.read(7).id == 7
        with pytest.raises(ApiError) as missing:
            client.pets.read(404)
        assert missing.value.status == 404 and missing.value.body == NotFound(message="missing")
        assert client.pets.create(PET) == PET
        assert client.pets.remove(3) is None
        with pytest.raises(ApiError) as gone:
            client.pets.remove(404)
        assert gone.value.body == NotFound(message="gone")
        assert client.pets.lookup("a b?c", active=True, trace="t-1") == Binding(name="a b?c", active=True, trace="t-1")
        assert client.pets.lookup("plain") == Binding(name="plain")
        assert client.pets.labels(["x", "y"]) == ["X", "Y"]
        kite = client.toys.echo(Kite(label="kk", length=2.5))
        assert isinstance(kite, Kite) and kite.length == 2.5
        ball = client.toys.echo(Ball(label="bb"))
        assert isinstance(ball, Ball) and ball.bounce == 3
        tags = client.tagging.echo(Tags.model_validate({"pet": "p", "color": "red"}), sort=5)
        assert tags.model_extra == {"color": "red", "sort": "5"}
        assert client.tagging.echo(Tags(pet="p"), sort="newest").model_extra == {"sort": "'newest'"}
        for bad in (lambda: client.pets.read(0), lambda: client.toys.echo(Ball.model_construct(label="b"))):
            with pytest.raises(ApiError) as invalid:
                bad()
            assert invalid.value.status in (400, 422)
        with pytest.raises(ApiError) as failed:
            client.pets.fail()
        assert failed.value.status == 500


def test_async_client() -> None:
    async def run() -> None:
        async with AsyncClient("http://test", http_client=async_http_client("features", SERVICES)) as client:
            assert (await client.pets.list(limit=3)).total == 3
            with pytest.raises(ApiError):
                await client.pets.read(404)
            assert isinstance(await client.toys.echo(Kite(label="kk", length=1)), Kite)

    asyncio.run(run())


def test_enum_unknown() -> None:
    lizard = Species("lizard")
    assert lizard.name == "UNKNOWN" and lizard.value == "lizard" and lizard not in list(Species)
    pet = Pet.model_validate_json('{"id":1,"name":"Liz","species":"lizard","born_at":"2024-01-01T00:00:00Z","note":null}')
    assert pet.species.name == "UNKNOWN" and pet.model_dump(mode="json")["species"] == "lizard"
    assert Species("dog") is Species.DOG
