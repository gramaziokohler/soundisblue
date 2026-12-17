"""The API's start-up code runs: the server's ``lifespan`` signal gets through every middleware.

uvicorn treats an app that raises on that signal as one without start-up code and serves it anyway, logging only an
INFO line. The database is then never migrated and every signed-in request fails (production, 2026-12-17).
"""

import asyncio
from contextlib import asynccontextmanager

import pytest
import uvicorn
from uvicorn.lifespan.on import LifespanOn

from middleware.body_limit import BodyLimitMiddleware, JsonBodyGuard
from middleware.session import SessionMiddleware


async def _start_and_stop(app) -> LifespanOn:
    """Start and stop ``app`` as uvicorn does, in its default lifespan mode ("auto")."""
    server = LifespanOn(uvicorn.Config(app, log_config=None))
    await server.startup()
    await server.shutdown()
    return server


@pytest.mark.parametrize("middleware", [JsonBodyGuard, SessionMiddleware, BodyLimitMiddleware])
def test_a_middleware_passes_the_start_signal_on(middleware):
    seen = []

    async def app(scope, receive, send):
        seen.append(scope["type"])
        assert (await receive())["type"] == "lifespan.startup"
        await send({"type": "lifespan.startup.complete"})
        assert (await receive())["type"] == "lifespan.shutdown"
        await send({"type": "lifespan.shutdown.complete"})

    server = asyncio.run(_start_and_stop(middleware(app)))
    assert seen == ["lifespan"]
    assert not server.error_occured


def test_the_real_app_runs_its_start_up_code(monkeypatch):
    main = pytest.importorskip("main")
    ran = []

    @asynccontextmanager
    async def recorded(app):
        ran.append("start")
        yield
        ran.append("stop")

    monkeypatch.setattr(main.app.router, "lifespan_context", recorded)
    server = asyncio.run(_start_and_stop(main.app))
    assert ran == ["start", "stop"]
    assert not server.error_occured
