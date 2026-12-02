"""Test harness: serves generated FastAPI or Django routes to the generated httpx clients without sockets."""

from __future__ import annotations

import asyncio
import inspect
import sys
import typing as _t
import warnings

import httpx

warnings.filterwarnings("ignore", category=DeprecationWarning)


def asyncify(service: object) -> object:
    """An object whose public methods are coroutine versions of ``service``'s (FastAPI services are async)."""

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


def sync_client(kind: str, server_package: str, services: dict[str, object], **extra: _t.Any) -> httpx.Client:
    """An httpx client whose transport is the generated server of ``kind`` (fastapi or django)."""
    if kind == "fastapi":
        routes = __import__(f"{server_package}.routes", fromlist=["create_app"])
        app = routes.create_app(**{k: asyncify(v) for k, v in services.items()}, **extra)
        from fastapi.testclient import TestClient

        return TestClient(app, raise_server_exceptions=False)
    import django
    from django.conf import settings

    if not settings.configured:
        settings.configure(ROOT_URLCONF="harness_urls", ALLOWED_HOSTS=["*"], DEBUG=False, SECRET_KEY="test", MIDDLEWARE=[])
        django.setup()
    urls = __import__(f"{server_package}.urls", fromlist=["urlpatterns"])
    module = type(sys)("harness_urls")
    module.urlpatterns = urls.urlpatterns(**services, **extra)
    sys.modules["harness_urls"] = module
    from django.core.wsgi import get_wsgi_application

    return httpx.Client(transport=httpx.WSGITransport(app=get_wsgi_application(), raise_app_exceptions=False))


def async_client(server_package: str, services: dict[str, object], **extra: _t.Any) -> httpx.AsyncClient:
    routes = __import__(f"{server_package}.routes", fromlist=["create_app"])
    app = routes.create_app(**{k: asyncify(v) for k, v in services.items()}, **extra)
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app))


def run_async(coro: _t.Awaitable[None]) -> None:
    asyncio.run(coro)  # type: ignore[arg-type]
