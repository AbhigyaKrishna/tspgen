"""Opt-in libraries: uuid.UUID and pydantic.EmailStr scalars, HTTP/2 and OpenTelemetry tracing of clients and servers."""

from __future__ import annotations

import uuid

import pydantic
import pytest
from conftest import LiveServer, asyncify, http_client
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

SPANS = InMemorySpanExporter()
_provider = TracerProvider()
_provider.add_span_processor(SimpleSpanProcessor(SPANS))
trace.set_tracer_provider(_provider)

ID = uuid.UUID("0b8e8c9e-3f0a-4d4b-9a51-1f2e3d4c5b6a")
TEAM = uuid.UUID("6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70")


def members():
    import libraries.models as m

    class Members:
        def read(self, ctx, id):
            assert isinstance(id, uuid.UUID)
            return m.Member(id=id, email="ana@acme.io", aliases=["a@acme.io"])

        def list(self, ctx, ids=None):
            assert ids is None or all(isinstance(i, uuid.UUID) for i in ids)
            return [m.Member(id=i, email="ana@acme.io") for i in ids or []]

        def create(self, ctx, member):
            assert isinstance(member.id, uuid.UUID) and member.team == TEAM
            return member

    return Members()


def test_uuid_and_email_models() -> None:
    import libraries.models as m

    member = m.Member(id=str(ID), email="ana@acme.io")
    assert member.id == ID and member.team == TEAM
    assert member.model_dump(mode="json") == {"id": str(ID), "email": "ana@acme.io", "team": str(TEAM)}
    with pytest.raises(pydantic.ValidationError):
        m.Member(id="not-a-uuid", email="ana@acme.io")
    with pytest.raises(pydantic.ValidationError):
        m.Member(id=ID, email="not an email")


def test_uuid_and_email_over_http(kind: str) -> None:
    from libraries.client import Client
    import libraries.models as m

    with Client("http://test", http_client=http_client(kind, "libraries", {"members": members()})) as client:
        member = client.members.read(ID)
        assert member.id == ID and member.aliases == ["a@acme.io"]
        assert [x.id for x in client.members.list(ids=[ID, TEAM])] == [ID, TEAM]
        created = client.members.create(m.Member(id=ID, email="ana@acme.io"))
        assert created.id == ID
    raw = http_client(kind, "libraries", {"members": members()})
    assert raw.get("http://test/members/not-a-uuid").status_code in (400, 422)
    bad = raw.post("http://test/members", json={"id": str(ID), "email": "nope"})
    assert bad.status_code in (400, 422)


def test_django_server_spans() -> None:
    SPANS.clear()
    raw = http_client("django", "libraries", {"members": members()})
    parent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
    assert raw.get(f"http://test/members/{ID}", headers={"traceparent": parent}).status_code == 200
    assert raw.get("http://test/members/not-a-uuid").status_code == 400
    spans = [s for s in SPANS.get_finished_spans() if s.kind == trace.SpanKind.SERVER]
    assert [s.name for s in spans] == ["GET /members/<str:id>"] * 2
    assert format(spans[0].context.trace_id, "032x") == "4bf92f3577b34da6a3ce929d0e0e4736"
    assert spans[0].attributes["http.response.status_code"] == 200
    assert spans[1].attributes["http.response.status_code"] == 400


def test_traced_client_and_fastapi_server() -> None:
    import libraries.fastapi_server.routes as routes
    from libraries.client import Client

    SPANS.clear()
    with LiveServer(routes.create_app(members=asyncify(members()))) as server, Client(server.url) as client:
        assert client._transport.http._transport._pool._http2  # the default client has HTTP/2 enabled
        assert client.members.read(ID).id == ID
    spans = SPANS.get_finished_spans()
    clients = [s for s in spans if s.kind == trace.SpanKind.CLIENT]
    servers = [s for s in spans if s.kind == trace.SpanKind.SERVER]
    assert len(clients) == 1 and len(servers) == 1
    assert servers[0].name == "GET /members/{id}"
    assert servers[0].context.trace_id == clients[0].context.trace_id
    assert servers[0].parent is not None and servers[0].parent.span_id == clients[0].context.span_id


def test_supplied_http_client_is_not_instrumented() -> None:
    import httpx
    from libraries.client import Client

    supplied = httpx.Client()
    with Client("http://test", http_client=supplied) as client:
        assert client._transport.http is supplied
        assert not getattr(supplied, "_is_instrumented_by_opentelemetry", False)
