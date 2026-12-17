"""An app for the account tests: the real middleware in clerk mode (a fake Clerk), the access check, and the routers of
identity, administration and share links, over a database and a fake Redis of the test's own.

``browser(name)`` signs a Clerk user in and returns its client; ``user(name)`` its row. Names are short words: the
Clerk id is ``user_<name>`` and the email ``<name>@example.com``.
"""

import asyncio
import sqlite3
from pathlib import Path
from typing import Optional

import fakeredis
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

import middleware.session as session
from config.constants import PLAN_MEMBER
from routers import admin, auth, clerk_webhooks, share
from services import plan_service
from services.admin_service import AdminService
from services.api_errors import ApiError, api_error_handler
from services.auth_session_service import AuthSessionService
from services.generation_credits import GenerationCredits
from services.job_store import AsyncJobStore
from services.metadata_store import MetadataStore
from services.rate_limiter import ClientRateLimiter
from services.share_service import ShareService
from tests.fixtures.clerk import ORIGIN, FakeClerk


class AccountsApp:
    def __init__(self, tmp_path: Path, monkeypatch, admins: tuple[str, ...] = ("root",)):
        self.tmp = tmp_path
        self.monkeypatch = monkeypatch
        self.clerk = FakeClerk().install(monkeypatch)
        monkeypatch.setenv("ADMIN_EMAILS", ",".join(f"{name}@example.com" for name in admins))
        self.path = str(tmp_path / "app.db")
        self.metadata = MetadataStore(self.path)
        self.metadata.init_db()
        for module in (session, auth):
            monkeypatch.setattr(module, "metadata_store", self.metadata)
        monkeypatch.setattr(session, "_user_limiter", ClientRateLimiter(10_000, 100_000, 60))
        monkeypatch.setattr(auth, "_exchange_limiter", ClientRateLimiter(10_000, 100_000, 60))
        monkeypatch.setattr(auth, "_subject_limiter", ClientRateLimiter(10_000, 100_000, 60))
        monkeypatch.setattr(auth, "_failed_limiter", ClientRateLimiter(10_000, 100_000, 60))
        self.credits = GenerationCredits(self.metadata)
        for module in (auth, plan_service):
            monkeypatch.setattr(module, "_credits", self.credits)
        self.sessions = AuthSessionService(self.metadata)
        monkeypatch.setattr(auth, "_service", self.sessions)
        monkeypatch.setattr(clerk_webhooks, "_service", self.sessions)
        self.server = fakeredis.FakeServer()
        self.jobs = AsyncJobStore(client=fakeredis.aioredis.FakeRedis(server=self.server, decode_responses=True))
        self.admin = AdminService(self.metadata, self.jobs)
        monkeypatch.setattr(admin, "_service", self.admin)
        monkeypatch.setattr(auth, "_admin", self.admin)
        self.shares = ShareService(self.metadata, projects=None)  # type: ignore[arg-type] - no model is read here
        share.init_share_router(self.shares)

        app = self.app = FastAPI(dependencies=[Depends(plan_service.enforce_access)])
        app.add_middleware(session.SessionMiddleware)
        app.add_exception_handler(ApiError, api_error_handler)
        for router in (auth.router, clerk_webhooks.router, admin.router, share.router, share.owner_router):
            app.include_router(router)
        self._browsers: dict[str, TestClient] = {}

    # ── people ───────────────────────────────────────────────────────────
    def browser(self, name: str, *, fva: Optional[list] = None) -> TestClient:
        """A browser signed in as ``name`` (signed in again when ``fva`` is given: the login's age in minutes)."""
        if name in self._browsers and fva is None:
            return self._browsers[name]
        subject = f"user_{name}"
        if subject not in self.clerk.users:
            self.clerk.add_user(subject, f"{name}@example.com", name=name.title())
        browser = TestClient(self.app, base_url="https://testserver", headers={"origin": ORIGIN})
        token = self.clerk.token(subject, f"sess_{name}", **({"fva": fva} if fva is not None else {}))
        response = browser.post("/api/auth/session", headers={"Authorization": f"Bearer {token}"})
        assert response.status_code == 200, response.text
        self._browsers[name] = browser
        return browser

    def anonymous(self) -> TestClient:
        return TestClient(self.app, base_url="https://testserver", headers={"origin": ORIGIN})

    def user(self, name: str) -> dict:
        return self.metadata.get_user_by_email(f"{name}@example.com") or {}

    def member(self, name: str) -> TestClient:
        browser = self.browser(name)
        self.metadata.set_user_plan(self.user(name)["user_hash"], PLAN_MEMBER)
        self.sessions.set_user_status(self.user(name)["user_hash"], "active")  # clears the cached plan
        return browser

    def project(self, name: str, title: str = "Lobby") -> str:
        self.browser(name)  # the account exists once it signed in
        user = self.user(name)
        return self.metadata.create_project(user["space_id"], title)["project_id"]

    def shared(self, name: str, title: str = "Lobby") -> tuple[str, str]:
        """A project of ``name`` with a link: (project_id, share_id)."""
        project_id = self.project(name, title)
        response = self.browser(name).post(f"/api/projects/{project_id}/share")
        assert response.status_code == 200, response.text
        return project_id, response.json()["share_id"]

    # ── storage ──────────────────────────────────────────────────────────
    def rows(self, sql: str, params: tuple = ()) -> list[tuple]:
        con = sqlite3.connect(self.path)
        try:
            return con.execute(sql, params).fetchall()
        finally:
            con.close()

    def rows_write(self, sql: str, params: tuple = ()) -> None:
        con = sqlite3.connect(self.path)
        try:
            with con:
                con.execute(sql, params)
        finally:
            con.close()

    def redis(self, coro):
        return asyncio.run(coro)
