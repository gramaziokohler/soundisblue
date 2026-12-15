"""Pairing of a Rhino plugin with a user, and the device tokens it gets (docs/reference/plugin-protocol.md § Pairing).

A signed-in user creates a single-use code (Redis, PLUGIN_PAIRING_CODE_TTL_S); the plugin trades it for a device
token. Only the token's sha256 is stored (``plugin_tokens``); the device id is the start of that hash, so the browser
can name and revoke a device without ever seeing a token. ``token_identity`` is what the middleware asks.
"""

import hashlib
import logging
import secrets
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import redis

from config.constants import (
    PLUGIN_DEVICE_ID_CHARS,
    PLUGIN_PAIRING_CODE_ALPHABET,
    PLUGIN_PAIRING_CODE_LENGTH,
    PLUGIN_PAIRING_CODE_TTL_S,
    PLUGIN_PAIRING_KEY_PREFIX,
    PLUGIN_TOKEN_BYTES,
    PLUGIN_TOKEN_PREFIX,
    PLUGIN_TOKEN_TOUCH_S,
    REDIS_URL,
)
from models.schemas import PluginDevice, PluginPairingCodeResponse, PluginPairResponse
from services.metadata_store import MetadataStore
from services.plugin_errors import PluginError

logger = logging.getLogger(__name__)

INVALID_CODE = "This code is not valid. Create a new one in the app."


@dataclass(frozen=True)
class PluginIdentity:
    """Who a device token speaks for."""
    user_hash: str
    email: str
    space_id: str
    device_id: str
    device_name: str


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def device_id_of(hashed: str) -> str:
    return hashed[:PLUGIN_DEVICE_ID_CHARS]


def token_identity(metadata: MetadataStore, token: str) -> Optional[PluginIdentity]:
    """The user and device of an active token, None for an unknown or revoked one. Blocks (SQLite)."""
    hashed = token_hash(token)
    user = metadata.plugin_token_user(hashed)
    if user is None:
        return None
    older = (datetime.now(timezone.utc) - timedelta(seconds=PLUGIN_TOKEN_TOUCH_S)).isoformat()
    if not user["last_used_at"] or user["last_used_at"] < older:
        try:
            metadata.touch_plugin_token(hashed, older)
        except sqlite3.OperationalError as exc:  # another process holds the write lock: the next call writes it
            logger.debug("last_used_at of device %s not written: %s", device_id_of(hashed), exc)
    space_id = user["space_id"] or metadata.ensure_space_id(user["user_hash"])
    return PluginIdentity(user["user_hash"], user["email"], space_id, device_id_of(hashed), user["device_name"])


def _normalized(code: str) -> str:
    return "".join(c for c in code.upper() if c not in " -")


class PluginPairing:
    """Codes and devices. Every method blocks (Redis, SQLite): call it from a thread."""

    def __init__(self, metadata: MetadataStore, url: str = REDIS_URL, client: Any = None):
        self._metadata = metadata
        self._redis = client or redis.from_url(url, decode_responses=True)

    def create_code(self, user_hash: str) -> PluginPairingCodeResponse:
        while True:
            code = "".join(secrets.choice(PLUGIN_PAIRING_CODE_ALPHABET) for _ in range(PLUGIN_PAIRING_CODE_LENGTH))
            if self._redis.set(PLUGIN_PAIRING_KEY_PREFIX + code, user_hash, ex=PLUGIN_PAIRING_CODE_TTL_S, nx=True):
                return PluginPairingCodeResponse(code=code, expires_in_s=PLUGIN_PAIRING_CODE_TTL_S)

    def pair(self, code: str, device_name: str) -> PluginPairResponse:
        """Trade a code for a token, once. Unknown, used and expired codes get one answer."""
        code = _normalized(code)
        valid = len(code) == PLUGIN_PAIRING_CODE_LENGTH and set(code) <= set(PLUGIN_PAIRING_CODE_ALPHABET)
        user_hash = self._take(PLUGIN_PAIRING_KEY_PREFIX + code) if valid else None
        if not user_hash or self._metadata.get_user(user_hash) is None:
            raise PluginError(400, "invalid_code", INVALID_CODE)
        token = PLUGIN_TOKEN_PREFIX + secrets.token_urlsafe(PLUGIN_TOKEN_BYTES)
        hashed = token_hash(token)
        self._metadata.add_plugin_token(hashed, user_hash, device_name)
        return PluginPairResponse(token=token, device_id=device_id_of(hashed), device_name=device_name)

    def _take(self, key: str) -> Optional[str]:
        """Read and delete in one MULTI, so two pair calls cannot both use a code (GETDEL needs Redis 6.2)."""
        with self._redis.pipeline() as pipe:
            value, _ = pipe.get(key).delete(key).execute()
        return value

    def list_devices(self, user_hash: str) -> list[PluginDevice]:
        return [
            PluginDevice(device_id=device_id_of(row["token_hash"]), device_name=row["device_name"],
                         created_at=row["created_at"], last_used_at=row["last_used_at"])
            for row in self._metadata.list_plugin_tokens(user_hash)
        ]

    def revoke(self, user_hash: str, device_id: str) -> None:
        for row in self._metadata.list_plugin_tokens(user_hash):
            if device_id_of(row["token_hash"]) == device_id:
                self._metadata.revoke_plugin_token(user_hash, row["token_hash"])
                return
        raise PluginError(404, "not_found", "This device does not exist.")
