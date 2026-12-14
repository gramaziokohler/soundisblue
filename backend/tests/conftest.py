"""Session-wide test setup for the backend suite."""

import os
import threading

import pytest

# Child processes spawned by tests must print UTF-8 like the production workers do
# (workers/_subprocess_common.py sets the same variables). Without this, a Windows console
# child encodes stdout as cp1252 and crashes on characters such as "→".
os.environ.setdefault("PYTHONUTF8", "1")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")


def pytest_configure(config):
    config.addinivalue_line("markers", "gpu: needs a CUDA GPU")
    config.addinivalue_line(
        "markers",
        "benchmark: reference-scene benchmark under tests/benchmarks (slow; "
        "still selected by default, deselect with -m 'not benchmark')",
    )


@pytest.fixture
def redis_for_child_processes(monkeypatch):
    """An empty Redis that processes spawned by the test reach through ``REDIS_URL``: an import asks the job queue
    which model versions are in use. CI has no Redis, and a developer's own must not decide a test."""
    from fakeredis import TcpFakeServer

    server = TcpFakeServer(("127.0.0.1", 0))
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("REDIS_URL", f"redis://127.0.0.1:{server.server_address[1]}/0")
    yield server
    server.shutdown()
    server.server_close()
