"""Model fidelity: exact numbers, encodings, defaults, enums, unions, lifecycle payloads and generic shapes."""

from __future__ import annotations

import datetime
import decimal
import json

import pytest
from conftest import http_client


def test_exact_numbers(kind: str) -> None:
    from bignumbers.client import Client as NumbersClient
    import bignumbers.models as m

    class Accounts:
        def read(self, ctx, id, after=None, total=None):
            return m.Account(id=id, balance=decimal.Decimal("12345678901234567890.123456789"), ratio=decimal.Decimal("0.1"), total=10**30, count=2**64 - 1, ids=[id], limits={"a": after or 0}, code=7, small=1)

        def create(self, ctx, account):
            return m.Account.model_validate(account.model_dump())

        def count(self, ctx):
            return 2**62

    with NumbersClient("http://test", http_client=http_client(kind, "bignumbers", {"accounts": Accounts()})) as client:
        account = client.accounts.read(9, after=3)
        assert account.balance == decimal.Decimal("12345678901234567890.123456789") and account.total == 10**30
        assert account.count == 2**64 - 1 and account.limits == {"a": 3}
        created = client.accounts.create(account)
        assert created.body.balance == account.balance
        assert client.accounts.count() == 2**62


def test_contract_models() -> None:
    import contracts.models as m
    from contracts.models import _runtime as rt

    exact = m.ExactNumbers(count=123456789012345678901234567890, exact=decimal.Decimal("0.1234567890123456789012345"), external=10**30)
    wire = rt.exact_json(exact.model_dump_json(context=rt.EXACT).encode())
    assert json.loads(wire, parse_float=decimal.Decimal) == {"count": 123456789012345678901234567890, "exact": decimal.Decimal("0.1234567890123456789012345"), "external": str(10**30)}
    assert rt.validate_json(m.ExactNumbers, wire) == exact
    defaults = m.ExactDefaults()
    assert defaults.code is m.HugeCode.EXACT and defaults.counts == [123456789012345678901234567890]
    assert defaults.by_name["exact"] == decimal.Decimal("12345678901234567890.1234567890123456789")
    assert isinstance(defaults.pet, m.WireEnvelopePet) and defaults.pet.payload.name == "Milo"
    assert defaults.date == datetime.datetime(2025, 1, 1, tzinfo=datetime.timezone.utc)
    nested = m.NestedDefault()
    assert isinstance(nested.result, m.NestedResultFirst) and isinstance(nested.animal, m.Cat)
    settings = m.Settings(kind="settings", version=2)
    assert settings.tags == ["a", "b"] and settings.config.enabled and settings.labels == {"region": "east"}
    assert m.Settings(kind="settings", version=2).tags is not settings.tags
    assert m.ExactLiteral(value=123456789012345678901234567890).value == 123456789012345678901234567890
    primitives = m.EncodedPrimitives(enabled=True, count=3, tags=["a", "b"], numbers=[1, 2])
    assert primitives.model_dump(mode="json")["enabled"] == "true" and primitives.model_dump(mode="json")["count"] == "3"
    strict = m.StrictOptional(maybe=None)
    assert strict.model_dump(mode="json") == {"maybe": None}
    assert m.StrictOptional().model_dump(mode="json") == {}
    with pytest.raises(Exception):
        m.Validated(names=["ok", "NO"])
    with pytest.raises(Exception):
        m.ConstrainedExtras.model_validate({"x": "1"})
    assert m.Mixed("auto") is m.Mixed.AUTOMATIC and m.Mixed(3) is m.Mixed.COUNT
    specialized = m.Specialized(number={"value": 1, "pair": [2, "x"]}, text={"value": "a", "pair": ["b", "c"]}, outcome={"reason": "r"})
    assert specialized.number.pair == (2, "x") and isinstance(specialized.outcome, m.Failure)
    holder = m.AnimalHolder.model_validate({"animal": {"kind": "cat", "name": "c", "lives": 9}})
    assert isinstance(holder.animal, m.Cat) and holder.animal.model_extra == {"lives": 9}
    codecs = m.GenericCodecs(boxes=[m.Box[rt.IntString](value=5)])
    assert codecs.model_dump(mode="json") == {"boxes": [{"value": "5"}]}


def test_lifecycle_models() -> None:
    import lifecycle.models as m

    assert "id" not in m.UserCreate.model_fields and "password" not in m.User.model_fields
    assert m.Patch().model_dump(mode="json") == {}
