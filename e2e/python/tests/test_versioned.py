"""e2e/spec/versioned.tsp at 2024-01-01: the API version is sent by the client and checked by the servers."""

from __future__ import annotations

import pytest
from conftest import http_client
from versioned.client import Client
from versioned.models import API_VERSION, Book, PageBook
from versioned.models.api import ApiError


class Books:
    def list(self, ctx, limit=None):
        return PageBook(items=[])

    def get(self, ctx, id):
        return Book.model_validate({"id": id, "title": "t"}) if "title" in Book.model_fields else Book.model_construct(id=id)

    def remove(self, ctx, id):
        return None


def test_api_version(kind: str) -> None:
    assert API_VERSION == "2024-01-01"
    http = http_client(kind, "versioned", {"books": Books()})
    assert Client("http://test", http_client=http).books.list().items == []
    with pytest.raises(ApiError) as missing:
        Client("http://test", http_client=http, api_version=None).books.list()
    assert missing.value.status in (400, 422)
    with pytest.raises(ApiError):
        Client("http://test", http_client=http, api_version="1999-01-01").books.remove(1)
    lenient = http_client(kind, "versioned", {"books": Books()}, validate_api_version=False)
    assert Client("http://test", http_client=lenient, api_version=None).books.remove(1) is None
