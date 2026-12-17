"""Session-wide test setup for the backend suite."""

import os
import threading

import pytest

# Child processes spawned by tests must print UTF-8 like the production workers do
# (workers/_subprocess_common.py sets the same variables). Without this, a Windows console
# child encodes stdout as cp1252 and crashes on characters such as "→".
os.environ.setdefault("PYTHONUTF8", "1")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")
# The per-network caps of free accounts (services/network_limits.py) count every test client as one network: many tests
# make several accounts or generations from it, so they run uncapped. tests/test_signup_rules.py and
# tests/test_generation_credits.py pass their own caps; test_signup_rules checks the real defaults in a child process.
os.environ.setdefault("FREE_SIGNUPS_PER_NETWORK_PER_DAY", "1000000")
os.environ.setdefault("FREE_GENERATIONS_PER_NETWORK_PER_DAY", "1000000")


def pytest_configure(config):
    config.addinivalue_line("markers", "gpu: needs a CUDA GPU")
    config.addinivalue_line(
        "markers",
        "benchmark: reference-scene benchmark under tests/benchmarks (slow; "
        "still selected by default, deselect with -m 'not benchmark')",
    )


@pytest.fixture
def redis_for_child_processes(monkeypatch):
    """An empty Redis for the worker processes a test starts: an import asks the job queue which model versions are
    in use. CI has no Redis, and a developer's own must not decide a test."""
    from fakeredis import TcpFakeServer

    from services import model_use
    from services.job_store import WorkerJobStore

    server = TcpFakeServer(("127.0.0.1", 0))
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"redis://127.0.0.1:{server.server_address[1]}/0"
    monkeypatch.setenv("REDIS_URL", url)  # Windows: the child imports everything again
    # Linux: the child is a fork and keeps what this process imported
    monkeypatch.setattr(WorkerJobStore.__init__, "__defaults__", (url, None))
    model_use._job_store.cache_clear()
    yield server
    server.shutdown()
    server.server_close()


@pytest.fixture(autouse=True)
def _test_clients_are_local(monkeypatch):
    """A TestClient's peer is "testclient" and its host "testserver": in the implicit dev mode (AUTH_MODE unset, no
    Cloudflare Access) the middleware would refuse them as not local. tests/test_implicit_dev_mode.py puts the real
    check back."""
    import middleware.session as session

    monkeypatch.setattr(session, "request_is_local", lambda request: True)
