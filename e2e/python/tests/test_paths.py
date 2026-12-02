"""e2e/spec/paths.tsp: URI-template paths with optional segments and reserved expansion."""

from __future__ import annotations

from conftest import http_client
from paths.client import Client
from paths.models import Echo


class Routes:
    def simple(self, ctx, id=None):
        return Echo(id=id)

    def segment(self, ctx, id=None):
        return Echo(id=id)

    def reserved(self, ctx, path):
        return Echo(path=path)

    def both(self, ctx, a, b=None):
        return Echo(a=a, b=b)


def test_paths(kind: str) -> None:
    with Client("http://test", http_client=http_client(kind, "paths", {"routes": Routes()})) as client:
        assert client.routes.simple(id="x") == Echo(id="x")
        assert client.routes.simple() == Echo()
        assert client.routes.segment(id="y") == Echo(id="y")
        assert client.routes.segment() == Echo()
        assert client.routes.reserved("a/b/c.txt") == Echo(path="a/b/c.txt")
        assert client.routes.both("p", b=2) == Echo(a="p", b=2)
        assert client.routes.both("p") == Echo(a="p")
