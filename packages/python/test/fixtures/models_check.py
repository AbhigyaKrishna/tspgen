"""Model checks on the generated features.tsp models (run by packages/python/test/emitter.test.ts)."""

from __future__ import annotations

import datetime
import decimal
import json

import pydantic
from app.models import AnyToy, Ball, Kite, Page, Pet, Sort, Species, Tags
from app.models import _runtime as rt

UTC = datetime.timezone.utc
pet = Pet(id=1, name="Rex", species=Species.BIRD, born_at=datetime.datetime(2024, 1, 2, tzinfo=UTC), note=None)
assert json.loads(pet.model_dump_json()) == {"id": 1, "name": "Rex", "species": "parrot", "born_at": "2024-01-02T00:00:00Z", "price": 1.25, "note": None}
exact = Pet.model_validate({**pet.model_dump(), "price": decimal.Decimal("12345678901234567890.123456789")})
wire = rt.exact_json(exact.model_dump_json(context=rt.EXACT).encode())
assert b"12345678901234567890.123456789" in wire, wire
assert rt.validate_json(Pet, wire).price == decimal.Decimal("12345678901234567890.123456789")
for invalid in ({"id": 0}, {"name": "R"}, {"species": "fish"}):
    try:
        Pet.model_validate({**pet.model_dump(), **invalid})
        raise AssertionError(f"accepted {invalid}")
    except pydantic.ValidationError:
        pass
toys = pydantic.TypeAdapter(list[AnyToy]).validate_json('[{"kind":"ball","label":"bb"},{"kind":"kite","label":"kk","length":1}]')
assert isinstance(toys[0], Ball) and toys[0].bounce == 3 and isinstance(toys[1], Kite)
assert pydantic.TypeAdapter(Sort).validate_python(5) == 5
tags = Tags.model_validate({"pet": "p", "extra": "x"})
assert tags.model_extra == {"extra": "x"} and json.loads(tags.model_dump_json()) == {"pet": "p", "extra": "x"}
try:
    Tags.model_validate({"pet": "p", "extra": 1})
    raise AssertionError("accepted a non-string additional property")
except pydantic.ValidationError:
    pass
page = Page[Pet](items=[pet], total=1)
assert Page[Pet].model_validate_json(page.model_dump_json()) == page
print("PASS")
