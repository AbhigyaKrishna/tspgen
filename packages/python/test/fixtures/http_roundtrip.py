"""Round trip of test/fixtures/http.tsp: auth, encodings, text/bytes bodies, replies, delimited arrays."""

from __future__ import annotations

import base64
import datetime
import sys

from harness import sync_client

from app.client import Client
from app.models import AccessoryCollar, AccessoryTag, Collar, Color, Item, Level, NameTag, Problem, User, WrappedCollar, WrappedTag
from app.models.api import ApiError, Authenticator, Reply

KIND = sys.argv[1]
UTC = datetime.timezone.utc
ITEM = Item(
    id="i1",
    level=Level.HIGH,
    seen=datetime.datetime(2024, 5, 6, 7, 8, 9, tzinfo=UTC),
    stamp=datetime.datetime(2024, 5, 6, 7, 8, 9, tzinfo=UTC),
    ttl=datetime.timedelta(seconds=90),
    wait=datetime.timedelta(minutes=2),
    data=b"\x00\xffhi",
    big=2**62,
    tags=["a"],
    meta={"x": 1},
    klass="first",
)


class Items:
    def list(self, ctx, ids=None, colors=None, levels=None):
        assert ctx.principals == {}, ctx.principals
        return [ITEM.model_copy(update={"id": ",".join(ids or []), "tags": [c.value for c in colors or []] + [str(l.value) for l in levels or []]})]

    def create(self, ctx, item):
        if item.id == "bad":
            raise ApiError(409, Problem(code="conflict"))
        if item.id == "plain":
            assert "nested" in item.model_fields_set and item.nested is None
            return Reply(item, 200)
        if item.id == "default":
            return item
        return Reply(item, 201, {"location": f"/items/{item.id}"})

    def note(self, ctx, id, note):
        return f"{id}:{note}"

    def blob(self, ctx, id, data):
        return data[::-1]

    def accessory(self, ctx, accessory):
        if isinstance(accessory, AccessoryCollar):
            return WrappedCollar(value=Collar(size=accessory.size))
        return WrappedTag(value=NameTag(text=accessory.text))


class Secure:
    def me(self, ctx):
        return User(user=next(iter(ctx.principals.values())))

    def basic(self, ctx):
        return User(user=ctx.principals["basic_auth"])


class Auth(Authenticator):
    def authenticate(self, scheme, credential, ctx):
        if scheme.attr == "bearer_auth" and credential == "token":
            return "bearer-user"
        if scheme.attr == "api_key_auth" and credential == "key":
            return "key-user"
        if scheme.attr == "basic_auth" and credential == ("ann", "pw"):
            return "ann"
        return None


http = sync_client(KIND, "app.server", {"items": Items(), "secure": Secure()}, authenticator=Auth())

with Client("http://test", http_client=http) as client:
    # Wire encodings survive the round trip.
    raw = ITEM.model_dump(mode="json")
    assert raw["seen"] == "Mon, 06 May 2024 07:08:09 GMT", raw["seen"]
    assert raw["stamp"] == 1714979289 and raw["ttl"] == 90 and raw["big"] == str(2**62), raw
    assert raw["data"] == base64.b64encode(b"\x00\xffhi").decode() and raw["class"] == "first", raw
    assert raw["color"] == "green" and "nested" not in raw and "day" not in raw, raw
    reply = client.items.create(ITEM)
    assert isinstance(reply, Reply) and reply.status == 201 and reply.headers["location"] == "/items/i1", reply
    assert reply.body == ITEM, reply.body
    plain = client.items.create(ITEM.model_copy(update={"id": "plain", "nested": None}))
    assert plain.status == 200 and plain.body.nested is None and "location" not in plain.headers, plain
    assert client.items.create(ITEM.model_copy(update={"id": "default"})).status == 201
    try:
        client.items.create(ITEM.model_copy(update={"id": "bad"}))
        raise AssertionError("expected 409")
    except ApiError as error:
        assert error.status == 409 and error.body == Problem(code="conflict"), (error.status, error.body)

    # Exploded, comma-delimited query and header arrays.
    [listed] = client.items.list(ids=["a", "b"], colors=[Color.RED, Color.GREEN], levels=[Level.LOW, Level.HIGH])
    assert listed.id == "a,b" and listed.tags == ["red", "green", "1", "2"], listed

    # Text and binary bodies.
    assert client.items.note("n 1", "hello") == "n 1:hello"
    assert client.items.blob("b", b"\x01\x02\x03") == b"\x03\x02\x01"

    # Discriminated unions, without and with an envelope.
    wrapped = client.items.accessory(AccessoryCollar(size=3))
    assert isinstance(wrapped, WrappedCollar) and wrapped.value.size == 3, wrapped
    wrapped = client.items.accessory(AccessoryTag(text="hi"))
    assert isinstance(wrapped, WrappedTag) and wrapped.value.text == "hi", wrapped

    # Authentication.
    for unauthenticated in (client.secure.me, client.secure.basic):
        try:
            unauthenticated()
            raise AssertionError("expected 401")
        except ApiError as error:
            assert error.status == 401, error.status

with Client("http://test", http_client=http, bearer_auth=lambda: "token") as client:
    assert client.secure.me() == User(user="bearer-user")
    # Items accepts NoAuth | BearerAuth: the token is sent and accepted.
    assert client.items.note("x", "y") == "x:y"
with Client("http://test", http_client=http, api_key_auth="key", basic_auth=("ann", "pw")) as client:
    assert client.secure.me() == User(user="key-user")
    assert client.secure.basic() == User(user="ann")
with Client("http://test", http_client=http, bearer_auth="wrong") as client:
    try:
        client.secure.me()
        raise AssertionError("expected 401")
    except ApiError as error:
        assert error.status == 401
print("PASS")
