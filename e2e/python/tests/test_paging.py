"""e2e/spec/paging.tsp: next links, continuation tokens, offsets and page indexes."""

from __future__ import annotations

import asyncio

from conftest import async_http_client, http_client
from paging.client import AsyncClient, Client
from paging.models import ItemsPage, LinkPage, Links, Pet, TokenPage

PETS = [Pet(id=i, name=f"pet{i}") for i in range(7)]


class Pets:
    def list_by_link(self, ctx, page=None):
        page = page or 0
        items = PETS[page * 3 : page * 3 + 3]
        more = (page + 1) * 3 < len(PETS)
        link = (f"/pets/links?page={page + 1}" if page % 2 == 0 else f"http://test/pets/links?page={page + 1}") if more else None
        return LinkPage(items=items, links=Links(next=link))

    def list_by_token(self, ctx, token=None, limit=None):
        start = int(token or 0)
        size = limit or 2
        end = start + size
        return TokenPage(items=PETS[start:end], next_token=str(end) if end < len(PETS) else None)

    def list_by_offset(self, ctx, offset=None, limit=None):
        start = offset or 0
        return ItemsPage(items=PETS[start : start + (limit or 3)])

    def list_by_index(self, ctx, page=None):
        page = page or 0
        return ItemsPage(items=PETS[page * 4 : page * 4 + 4])


def test_paging(kind: str) -> None:
    with Client("http://test", http_client=http_client(kind, "paging", {"pets": Pets()})) as client:
        assert [p.id for p in client.pets.list_by_link_items()] == list(range(7))
        assert len(list(client.pets.list_by_link_pages())) == 3
        assert [p.id for p in client.pets.list_by_token_items(limit=3)] == list(range(7))
        assert [p.id for p in client.pets.list_by_offset_items(limit=2)] == list(range(7))
        assert [p.id for p in client.pets.list_by_index_items()] == list(range(7))
        assert [p.id for p in client.pets.list_by_offset_items(offset=5)] == [5, 6]
        assert client.pets.list_by_token(limit=1).next_token == "1"


def test_async_paging() -> None:
    async def run() -> None:
        async with AsyncClient("http://test", http_client=async_http_client("paging", {"pets": Pets()})) as client:
            assert [p.id async for p in client.pets.list_by_token_items(limit=4)] == list(range(7))
            assert [p.id async for p in client.pets.list_by_link_items()] == list(range(7))

    asyncio.run(run())
