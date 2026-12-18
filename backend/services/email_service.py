"""Email through Resend (https://resend.com, HTTPS API): plain text only, no tracking, no HTML.

``send`` returns at once and never raises: the request goes to Resend from a small background thread pool, so neither
the caller's request nor its thread waits on the network. A failure is logged with its kind or HTTP status only,
never the key, the address or the message. ``RESEND_API_KEY`` is read when used (``enabled``); unset, every send is
skipped and the service says so once, at start. ``EMAIL_FROM`` is the sender, ``SITE_URL`` the address links point at.
"""

from __future__ import annotations

import logging
import os
from concurrent.futures import ThreadPoolExecutor
from typing import Callable, Optional

import httpx

from config.constants import (
    EMAIL_FROM_DEFAULT,
    EMAIL_FROM_ENV,
    EMAIL_HTTP_OK_MAX,
    EMAIL_SEND_THREADS,
    EMAIL_TIMEOUT_S,
    RESEND_API_KEY_ENV,
    RESEND_API_URL,
    SITE_URL_DEFAULT,
    SITE_URL_ENV,
)

logger = logging.getLogger(__name__)


def site_url() -> str:
    """The address of the site as people type it, without a trailing slash (``SITE_URL``)."""
    return (os.environ.get(SITE_URL_ENV, "").strip() or SITE_URL_DEFAULT).rstrip("/")


def _api_key() -> str:
    return os.environ.get(RESEND_API_KEY_ENV, "").strip()


class EmailService:
    def __init__(self, post: Callable[..., httpx.Response] = httpx.post,
                 run: Optional[Callable[[Callable[[], None]], object]] = None) -> None:
        """``post`` makes the HTTP call; ``run`` takes the job that does it (a thread pool unless a test replaces it)."""
        self._post = post
        self._run = run if run is not None else ThreadPoolExecutor(
            max_workers=EMAIL_SEND_THREADS, thread_name_prefix="email").submit
        if not self.enabled:
            logger.info("%s is not set: no email will be sent.", RESEND_API_KEY_ENV)

    @property
    def enabled(self) -> bool:
        return bool(_api_key())

    def send(self, to: list[str], subject: str, text: str, reply_to: Optional[str] = None) -> None:
        """Queue one plain-text email; does nothing without a key or a recipient. Never blocks, never raises."""
        key = _api_key()
        if not key or not to:
            return
        payload: dict = {"from": os.environ.get(EMAIL_FROM_ENV, "").strip() or EMAIL_FROM_DEFAULT, "to": list(to),
                         "subject": subject, "text": text}
        if reply_to:
            payload["reply_to"] = reply_to
        try:
            self._run(lambda: self._deliver(key, payload))
        except RuntimeError as exc:  # the pool is shut down (the process is stopping)
            logger.warning("An email could not be sent: %s", type(exc).__name__)

    def _deliver(self, key: str, payload: dict) -> None:
        try:
            response = self._post(RESEND_API_URL, json=payload, headers={"Authorization": f"Bearer {key}"},
                                  timeout=EMAIL_TIMEOUT_S)
        except Exception as exc:  # noqa: BLE001 - nothing may escape a background job; only the kind is logged
            logger.warning("An email could not be sent: %s", type(exc).__name__)
            return
        if response.status_code > EMAIL_HTTP_OK_MAX:
            logger.warning("An email could not be sent: Resend answered %s", response.status_code)
