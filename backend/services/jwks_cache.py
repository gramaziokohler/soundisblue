"""The signing keys of one token issuer (Clerk, Cloudflare Access), downloaded rarely and never on demand of a stranger.

``PyJWKClient`` downloads the key set again for every token whose key id it does not know, so random key ids would
make every request a download (and, on the event loop, a stall). ``KeySet`` keeps the keys for ``lifespan_s``, makes
at most one download per JWKS_MIN_DOWNLOAD_INTERVAL_S whatever the tokens name, and remembers unknown ids for
JWKS_UNKNOWN_KID_TTL_S (at most JWKS_UNKNOWN_KIDS_MAX of them). A failed download keeps the keys already known.
Blocking (a download): call it in a thread.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import OrderedDict
from typing import Optional

import jwt
from jwt import PyJWK, PyJWKClient, PyJWKSet

from config.constants import JWKS_MIN_DOWNLOAD_INTERVAL_S, JWKS_UNKNOWN_KID_TTL_S, JWKS_UNKNOWN_KIDS_MAX

logger = logging.getLogger(__name__)


def _clock() -> float:
    return time.monotonic()


class UnknownSigningKey(jwt.PyJWKClientError):
    """The token names a key the issuer's set does not hold (now)."""


class KeySet:
    def __init__(self, url: str, lifespan_s: float, timeout_s: float) -> None:
        self._client = PyJWKClient(url, cache_jwk_set=False, cache_keys=False, timeout=timeout_s)
        self._lifespan_s = lifespan_s
        self._keys: dict[str, PyJWK] = {}
        self._fetched_at: Optional[float] = None  # last good download
        self._tried_at: Optional[float] = None  # last download, good or not
        self._unknown: OrderedDict[str, float] = OrderedDict()  # key id -> when it was found missing
        self._lock = threading.Lock()

    def signing_key(self, token: str) -> PyJWK:
        """The key of the token's ``kid``. Raises UnknownSigningKey, or PyJWT's error for a malformed token."""
        kid = jwt.get_unverified_header(token).get("kid")
        if not isinstance(kid, str) or not kid:
            raise UnknownSigningKey("the token names no key")
        now = _clock()
        with self._lock:
            fresh = self._fetched_at is not None and now - self._fetched_at < self._lifespan_s
            known = self._keys.get(kid)
            if known is not None and fresh:
                return known
            seen_missing = self._unknown.get(kid)
            if fresh and seen_missing is not None and now - seen_missing < JWKS_UNKNOWN_KID_TTL_S:
                raise UnknownSigningKey("unknown key id")
            if self._tried_at is not None and now - self._tried_at < JWKS_MIN_DOWNLOAD_INTERVAL_S:
                if known is not None:  # stale, but nothing newer may be asked for yet
                    return known
                self._forget_later(kid, now)
                raise UnknownSigningKey("unknown key id")
            self._tried_at = now
        try:
            keys = {k.key_id: k for k in PyJWKSet.from_dict(self._client.fetch_data()).keys if k.key_id}
        except jwt.PyJWKClientError as exc:  # network, or a set without usable keys: keep what we have
            logger.warning("Signing keys not downloaded: %s", type(exc).__name__)
            if known is not None:
                return known
            raise UnknownSigningKey("keys not available") from None
        except jwt.PyJWKSetError:
            logger.warning("Signing keys not usable")
            if known is not None:
                return known
            raise UnknownSigningKey("keys not available") from None
        with self._lock:
            self._keys, self._fetched_at = keys, _clock()
            key = keys.get(kid)
            if key is None:
                self._forget_later(kid, now)
                raise UnknownSigningKey("unknown key id")
            self._unknown.pop(kid, None)
            return key

    def _forget_later(self, kid: str, now: float) -> None:
        """Remember ``kid`` as missing; the oldest entries go first. Under the lock."""
        self._unknown[kid] = now
        self._unknown.move_to_end(kid)
        while len(self._unknown) > JWKS_UNKNOWN_KIDS_MAX:
            self._unknown.popitem(last=False)
