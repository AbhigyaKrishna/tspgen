"""Serves generated FastAPI or Django routes to the generated httpx clients (in-process, no sockets)."""

from __future__ import annotations

import inspect
import pathlib
import socket
import sys
import threading
import time
import typing as _t
import warnings

import httpx
import pytest

warnings.filterwarnings("ignore", category=DeprecationWarning)

GENERATED = pathlib.Path(__file__).resolve().parent.parent / "generated"
for directory in sorted(GENERATED.iterdir()) if GENERATED.exists() else []:
    sys.path.insert(0, str(directory))

KINDS = ["fastapi", "django"]


def asyncify(service: object) -> object:
    """Coroutine versions of a service's public methods (FastAPI services are async; sync ones work too)."""

    class Async:
        pass

    result = Async()
    for name in dir(service):
        if name.startswith("_"):
            continue
        method = getattr(service, name)
        if callable(method):

            def bind(fn: _t.Callable[..., _t.Any]) -> _t.Callable[..., _t.Any]:
                async def call(*args: _t.Any, **kwargs: _t.Any) -> _t.Any:
                    value = fn(*args, **kwargs)
                    return await value if inspect.isawaitable(value) else value

                return call

            setattr(result, name, bind(method))
    return result


_django_ready = False


def fastapi_app(package: str, services: dict[str, object], **extra: _t.Any) -> _t.Any:
    routes = __import__(f"{package}.fastapi_server.routes", fromlist=["create_app"])
    return routes.create_app(**{k: asyncify(v) for k, v in services.items()}, **extra)


def http_client(kind: str, package: str, services: dict[str, object], **extra: _t.Any) -> httpx.Client:
    """An httpx client whose transport is the generated server of ``kind`` for ``package``."""
    global _django_ready
    if kind == "fastapi":
        from fastapi.testclient import TestClient

        return TestClient(fastapi_app(package, services, **extra), raise_server_exceptions=False)
    import django
    from django.conf import settings

    if not _django_ready:
        settings.configure(ROOT_URLCONF="e2e_urls", ALLOWED_HOSTS=["*"], DEBUG=False, SECRET_KEY="test", MIDDLEWARE=[])
        django.setup()
        _django_ready = True
    from django.urls import clear_url_caches

    urls = __import__(f"{package}.django_server.urls", fromlist=["urlpatterns"])
    module = type(sys)("e2e_urls")
    module.urlpatterns = urls.urlpatterns(**services, **extra)  # type: ignore[attr-defined]
    sys.modules["e2e_urls"] = module
    clear_url_caches()
    from django.core.wsgi import get_wsgi_application

    return httpx.Client(transport=httpx.WSGITransport(app=get_wsgi_application(), raise_app_exceptions=False))


def async_http_client(package: str, services: dict[str, object], **extra: _t.Any) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=fastapi_app(package, services, **extra)))


class LiveServer:
    """A FastAPI app served by uvicorn on a free local port (WebSockets)."""

    def __init__(self, app: _t.Any) -> None:
        import uvicorn

        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        self.server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=self.port, log_level="warning", ws="websockets-sansio"))
        self.thread = threading.Thread(target=self.server.run, daemon=True)

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def __enter__(self) -> LiveServer:
        self.thread.start()
        deadline = time.time() + 10
        while not self.server.started:
            if time.time() > deadline:
                raise RuntimeError("uvicorn did not start")
            time.sleep(0.02)
        return self

    def __exit__(self, *exc: object) -> None:
        self.server.should_exit = True
        self.thread.join(5)


@pytest.fixture(params=KINDS)
def kind(request: pytest.FixtureRequest) -> str:
    return request.param
