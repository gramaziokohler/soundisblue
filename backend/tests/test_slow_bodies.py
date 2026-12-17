"""Slow request bodies: a client that sends its body a byte at a time must not hold up anybody else."""

import asyncio

import middleware.body_limit as body_limit
from middleware.body_limit import JsonBodyGuard

URL = "/api/orchestrate"


def _scope(user: str, length: int, method: str = "POST", path: str = URL) -> dict:
    return {
        "type": "http", "method": method, "path": path, "raw_path": path.encode(), "query_string": b"",
        "headers": [(b"content-type", b"application/json"), (b"content-length", str(length).encode())],
        "client": ("127.0.0.1", 1), "server": ("testserver", 80), "scheme": "http",
        "state": {"user_hash": user, "session_id": user},
    }


async def _app(scope, receive, send):
    await receive()
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": b"ok"})


async def _send_nothing(_message):
    return None


def _never_finishes():
    first = True

    async def receive():
        nonlocal first
        if first:
            first = False
            return {"type": "http.request", "body": b"{", "more_body": True}
        await asyncio.Event().wait()

    return receive


def _whole(body: bytes):
    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    return receive


async def _status(guard, scope, receive) -> int:
    statuses = []

    async def send(message):
        if message["type"] == "http.response.start":
            statuses.append(message["status"])

    await guard(scope, receive, send)
    return statuses[0]


def test_slow_bodies_of_others_do_not_hold_up_a_request():
    async def run():
        guard = JsonBodyGuard(_app)
        limit = body_limit.json_rule("POST", URL).max_bytes
        slow = [asyncio.create_task(guard(_scope(f"attacker{i % 5}", limit), _never_finishes(), _send_nothing))
                for i in range(60)]
        await asyncio.sleep(0.05)
        try:
            return await asyncio.wait_for(_status(guard, _scope("real", 2), _whole(b"{}")), 2)
        finally:
            for task in slow:
                task.cancel()
            await asyncio.gather(*slow, return_exceptions=True)

    assert asyncio.run(run()) == 200


def test_a_body_that_never_arrives_is_given_up(monkeypatch):
    monkeypatch.setattr(body_limit, "JSON_BODY_TIMEOUT_S", 0.05)
    guard = JsonBodyGuard(_app)
    assert asyncio.run(_status(guard, _scope("slow", 100), _never_finishes())) == 408
    assert asyncio.run(_status(guard, _scope("slow", 2), _whole(b"{}"))) == 200  # and leaves nothing taken


def test_a_long_answer_holds_nothing_of_the_budget():
    async def run():
        started, finish = asyncio.Event(), asyncio.Event()

        async def streaming(scope, receive, send):
            await receive()
            held.append(body_limit._parse_budget.in_use())
            await send({"type": "http.response.start", "status": 200, "headers": []})
            started.set()
            await finish.wait()

        held: list[int] = []
        task = asyncio.create_task(JsonBodyGuard(streaming)(_scope("u", 9), _whole(b'{"a": 1} '), _send_nothing))
        await started.wait()
        during = body_limit._parse_budget.in_use()
        finish.set()
        await task
        return held[0], during, body_limit._parse_budget.in_use()

    assert asyncio.run(run()) == (9, 0, 0)


def test_a_handler_that_fails_gives_its_share_back():
    async def failing(scope, receive, send):
        raise RuntimeError("boom")

    async def run():
        try:
            await JsonBodyGuard(failing)(_scope("u", 2), _whole(b"{}"), _send_nothing)
        except RuntimeError:
            pass
        return body_limit._parse_budget.in_use()

    assert asyncio.run(run()) == 0
