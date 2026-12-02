"""e2e/spec/websocket.tsp: FastAPI WebSocket routes and the client's ``websockets`` connections (Django has none)."""

from __future__ import annotations

import asyncio

import pytest
from conftest import LiveServer, fastapi_app
from websocket.client import AsyncClient, Client
from websocket.models.api import Authenticator


class Sockets:
    async def connect(self, ctx, websocket, room, target, trace=None, sid=None, labels=None, ids=None):
        await websocket.accept()
        message = await websocket.receive_text()
        await websocket.send_text(f"{room}|{target}|{trace}|{sid}|{labels}|{ids}|{ctx.principals['bearer_auth']}|{message}")
        await websocket.close()

    async def collisions(self, ctx, websocket, http, base_url, consume):
        await websocket.accept()
        await websocket.send_text(f"{http}{base_url}{consume}")
        await websocket.close()

    async def closing(self, ctx, websocket):
        await websocket.accept()
        await websocket.close(code=4000, reason="bye")


class Auth(Authenticator):
    def authenticate(self, scheme, credential, ctx):
        return "user" if credential == "token" else None


def test_websockets() -> None:
    app = fastapi_app("websocket", {"sockets": Sockets()}, authenticator=Auth())
    with LiveServer(app) as server:
        client = Client(server.url, bearer_auth="token")
        with client.sockets.connect("r 1", "t", trace="tr", sid="s", labels=["a", "b"], ids=[1, 2]) as ws:
            ws.send("hi")
            assert ws.recv() == "r 1|t|tr|s|['a', 'b']|[1, 2]|user|hi"
        with client.sockets.collisions("h", "b", "c") as ws:
            assert ws.recv() == "hbc"
        import websockets.exceptions

        with Client(server.url).sockets.closing() as ws:
            with pytest.raises(websockets.exceptions.ConnectionClosed) as closed:
                ws.recv()
            assert closed.value.rcvd.code == 4000
        with pytest.raises(Exception):
            with Client(server.url, bearer_auth="wrong").sockets.connect("r", "t") as ws:
                ws.recv()

        async def run() -> None:
            async with AsyncClient(server.url, bearer_auth="token").sockets.connect("a", "b") as ws:
                await ws.send("x")
                assert (await ws.recv()).endswith("|user|x")

        asyncio.run(run())
