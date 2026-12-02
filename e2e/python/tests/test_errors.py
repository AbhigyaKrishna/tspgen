"""e2e/spec/errors.tsp: undeclared and declared errors, validation failures and multipart decoding errors."""

from __future__ import annotations

import pytest
from conftest import http_client
from errors.client import Client
from errors.models import Fault, Item, NoteForm
from errors.models.api import ApiError


class Items:
    def get(self, ctx, id):
        if id == 1:
            raise ApiError(body=Fault(code="gone"), headers={"x-fault": "yes"})
        if id == 2:
            raise ApiError(418, "teapot")
        return Item(name="n", note=None)

    def search(self, ctx, q):
        return [Item(name=q, note="found")]

    def create(self, ctx, item):
        return item

    def note(self, ctx, body):
        return Item(name=body.title, note=None)


def test_errors(kind: str) -> None:
    with Client("http://test", http_client=http_client(kind, "errors", {"items": Items()})) as client:
        with pytest.raises(ApiError) as fault:
            client.items.get(1)
        assert fault.value.status == 500 and fault.value.body == Fault(code="gone") and fault.value.headers["x-fault"] == "yes"
        with pytest.raises(ApiError) as teapot:
            client.items.get(2)
        assert teapot.value.status == 418 and teapot.value.body == "teapot"
        assert client.items.search("q") == [Item(name="q", note="found")]
        assert client.items.note(NoteForm(title="t")).name == "t"
        http = client._transport.http
        missing = http.get("http://test/items")
        assert missing.status_code in (400, 422) and "q" in missing.text
        bad = http.post("http://test/items", content=b'{"name": 1}', headers={"content-type": "application/json"})
        assert bad.status_code in (400, 422)
        bad_form = http.post("http://test/items/notes", content=b"--x--\r\n", headers={"content-type": "multipart/form-data; boundary=x"})
        assert bad_form.status_code in (400, 422)
        assert http.get("http://test/items/abc").status_code in (400, 422)
