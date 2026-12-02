"""e2e/spec/secure.tsp: bearer, API key, custom schemes, alternatives, combinations and 401 refresh."""

from __future__ import annotations

import pytest
from conftest import http_client
from secure.client import Client
from secure.models import Greeting
from secure.models.api import ApiError, Authenticator, SseEvent


class Auth(Authenticator):
    def authenticate(self, scheme, credential, ctx):
        if scheme.kind == "bearer":
            return "bearer" if credential == "token" else None
        if scheme.kind == "apiKey":
            return "partner" if credential == "key" else None
        if scheme.kind == "custom":
            return "signed" if credential.headers.get("X-Signature") == "sig" else None
        return None


def greet(name):
    return lambda self, ctx: Greeting(message=f"{name}:{','.join(sorted(ctx.principals))}")


def service(*names):
    return type("Service", (), {n: greet(n) for n in names})()


SERVICES = {
    "secure": service("secret", "open", "optional", "either", "both"),
    "partner": service("list", "bearer"),
    "lobby": service("index", "members"),
    "items": service("list", "create", "purge"),
    "signed": service("either", "only"),
    "stream": type("S", (), {"ticks": lambda self, ctx: iter([SseEvent(1, "tick"), SseEvent(2, "tick")]), "ticks_plugin": lambda self, ctx: iter([SseEvent(3, "tick")])})(),
}


def signature(scheme, request):
    request.headers["X-Signature"] = "sig"


def status(call) -> int:
    try:
        call()
        return 200
    except ApiError as error:
        return error.status


def test_auth(kind: str) -> None:
    http = http_client(kind, "secure", SERVICES, authenticator=Auth())
    anonymous = Client("http://test", http_client=http)
    bearer = Client("http://test", http_client=http, bearer_auth="token")
    partner = Client("http://test", http_client=http, partner_key="key")
    both = Client("http://test", http_client=http, bearer_auth=lambda: "token", partner_key="key")
    signed = Client("http://test", http_client=http, custom_auth=signature)
    assert status(anonymous.secure.secret) == 401
    assert bearer.secure.secret().message == "secret:bearer_auth"
    assert anonymous.secure.open().message == "open:"
    assert anonymous.secure.optional().message == "optional:"
    assert bearer.secure.optional().message == "optional:bearer_auth"
    assert partner.secure.either().message == "either:partner_key"
    assert status(partner.secure.both) == 401
    assert both.secure.both().message == "both:bearer_auth,partner_key"
    assert partner.partner.list().message == "list:partner_key"
    assert status(partner.partner.bearer) == 401
    assert anonymous.lobby.index().message == "index:"
    assert status(anonymous.lobby.members) == 401
    assert anonymous.items.list().message == "list:"
    assert status(anonymous.items.create) == 401
    assert both.items.purge().message == "purge:bearer_auth,partner_key"
    assert signed.signed.only().message == "only:signature_auth"
    assert signed.signed.either().message == "either:signature_auth"
    assert status(anonymous.signed.only) == 401
    assert [e.data for e in bearer.stream.ticks()] == [1, 2]
    assert status(anonymous.stream.ticks) == 401


def test_refresh_on_unauthorized(kind: str) -> None:
    token = {"value": "stale"}
    refreshes = []

    def refresh() -> bool:
        refreshes.append(1)
        token["value"] = "token"
        return True

    http = http_client(kind, "secure", SERVICES, authenticator=Auth())
    client = Client("http://test", http_client=http, bearer_auth=lambda: token["value"], on_unauthorized=refresh)
    assert client.secure.secret().message == "secret:bearer_auth"
    assert refreshes == [1]
    with pytest.raises(ApiError):
        Client("http://test", http_client=http, bearer_auth="bad", on_unauthorized=lambda: True).secure.secret()
