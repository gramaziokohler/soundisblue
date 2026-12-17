"""Per-network daily caps of free accounts: new accounts, and scene generations.

A *network* is the client address as ``utils/client_address.client_ip`` gives it (an IPv4 address, or an IPv6 /64
written as ``2001:db8::/64``). Its counters are rows of ``daily_usage`` (the table that already counts
FREE_GENERATIONS_PER_DAY_ALL, in app.db, so a count and its refund share one transaction with the generation), with the
scope ``net:<keyed hash>``. The hash is an HMAC-SHA256 of the UTC day and the address under a server secret
(``NETWORK_HASH_SECRET``, else one made once and kept in ``app_settings``): the address itself is never stored, and as
the day is part of the key, two days of one network cannot be linked. Counters of earlier days are deleted
(``purge_network_usage``, once per process and day), and a generation forgets its network after its day.

Networks of ``FREE_LIMIT_EXEMPT_NETWORKS`` have no scope: they are neither counted nor refused. Anything else is
counted, even a key that is no address ("unknown": a request without a peer), so that it is no way round the caps.
Members are never passed here by the callers. Every method blocks (SQLite): call it in a thread, and inside the
``store.transaction()`` that also creates the account or the generation.
"""

import hmac
import ipaddress
import logging
import os
import secrets
import time
from datetime import datetime, timezone
from hashlib import sha256
from typing import Callable, Iterable, Optional, Union

from config import constants
from services.api_errors import ApiError
from services.metadata_store import MetadataStore

logger = logging.getLogger(__name__)

Network = Union[ipaddress.IPv4Network, ipaddress.IPv6Network]


def parse_networks(entries: Union[str, Iterable[str]]) -> tuple[Network, ...]:
    """CIDR entries (a comma-separated text, or a list) as networks; an entry that is not one is logged and skipped."""
    parts = entries.split(",") if isinstance(entries, str) else entries
    networks = []
    for part in parts:
        text = part.strip()
        if not text:
            continue
        try:
            networks.append(ipaddress.ip_network(text, strict=False))
        except ValueError:
            logger.warning("FREE_LIMIT_EXEMPT_NETWORKS: %r is not a network, ignored", text)
    return tuple(networks)


def _within(address: str, networks: tuple[Network, ...]) -> bool:
    """``address`` (an IP, or the CIDR of an IPv6 /64) lies inside one of ``networks``."""
    try:
        if "/" in address:
            network = ipaddress.ip_network(address, strict=False)
            return any(network.version == n.version and network.subnet_of(n) for n in networks)
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    return any(ip.version == n.version and ip in n for n in networks)


class NetworkLimits:
    def __init__(
        self,
        store: MetadataStore,
        clock: Callable[[], float] = time.time,
        *,
        secret: Optional[str] = None,
        exempt: Optional[tuple[Network, ...]] = None,
        signups_per_day: Optional[int] = None,
        generations_per_day: Optional[int] = None,
    ) -> None:
        """The arguments replace the environment's settings (tests); left out, each is read when used."""
        self._store = store
        self._clock = clock
        self._secret = secret
        self._exempt = exempt
        self._signups = signups_per_day
        self._generations = generations_per_day
        self._purged_day: Optional[str] = None

    # ── who is counted ───────────────────────────────────────────────────
    def day(self) -> str:
        return datetime.fromtimestamp(self._clock(), timezone.utc).strftime("%Y-%m-%d")

    def scope_of(self, address: Optional[str]) -> Optional[str]:
        """The counter scope of a network today; None when it is exempt (no limit) or there is no address."""
        if not address:
            return None
        exempt = self._exempt if self._exempt is not None else parse_networks(constants.FREE_LIMIT_EXEMPT_NETWORKS)
        if _within(address, exempt):
            return None
        digest = hmac.new(self._key(), f"{self.day()}|{address}".encode("utf-8"), sha256).hexdigest()
        return constants.USAGE_SCOPE_NETWORK_PREFIX + digest[: constants.NETWORK_HASH_HEX_CHARS]

    def _key(self) -> bytes:
        if self._secret is None:
            configured = os.environ.get(constants.NETWORK_HASH_SECRET_ENV, "").strip()
            self._secret = configured or self._stored_secret()
        return self._secret.encode("utf-8")

    def _stored_secret(self) -> str:
        """A random secret made once and kept in app_settings (race-free: one transaction)."""
        store = self._store
        with store.transaction():
            secret = store.get_setting(constants.APP_SETTING_NETWORK_HASH_SECRET)
            if not secret:
                secret = secrets.token_hex(constants.NETWORK_HASH_SECRET_BYTES)
                store.set_setting(constants.APP_SETTING_NETWORK_HASH_SECRET, secret)
                logger.warning("%s is not set: made a secret for the network counters and kept it in app.db",
                               constants.NETWORK_HASH_SECRET_ENV)
        return secret

    def _purge(self) -> None:
        today = self.day()
        if self._purged_day != today:
            self._store.purge_network_usage(constants.USAGE_SCOPE_NETWORK_PREFIX, today)
            self._purged_day = today

    # ── new accounts ─────────────────────────────────────────────────────
    def check_signup(self, scope: Optional[str]) -> None:
        """429 "network_signup_limit" when the network has made all the free accounts it may today."""
        if scope is None:
            return
        cap = self._signups if self._signups is not None else constants.FREE_SIGNUPS_PER_NETWORK_PER_DAY
        if self._store.get_daily_usage(self.day(), scope, constants.USAGE_NETWORK_SIGNUPS) >= cap:
            raise ApiError(429, "Too many new accounts from this connection today. Try again tomorrow.",
                           constants.API_ERROR_NETWORK_SIGNUP_LIMIT)

    def count_signup(self, scope: Optional[str]) -> None:
        if scope is None:
            return
        self._purge()
        self._store.add_daily_usage(self.day(), scope, constants.USAGE_NETWORK_SIGNUPS, 1)

    # ── generations ──────────────────────────────────────────────────────
    def check_generation(self, scope: Optional[str]) -> None:
        """429 "network_limit" when the free accounts of the network have started all the scenes they may today."""
        if scope is None:
            return
        cap = self._generations if self._generations is not None else constants.FREE_GENERATIONS_PER_NETWORK_PER_DAY
        if self._store.get_daily_usage(self.day(), scope, constants.USAGE_NETWORK_FREE_GENERATIONS) >= cap:
            raise ApiError(429, "Too many free generations from this connection today. Try again tomorrow, or "
                                "request a full account.", constants.API_ERROR_NETWORK_LIMIT)

    def count_generation(self, scope: Optional[str]) -> None:
        if scope is None:
            return
        self._purge()
        self._store.add_daily_usage(self.day(), scope, constants.USAGE_NETWORK_FREE_GENERATIONS, 1)

    def give_back_generation(self, scope: Optional[str], day: str) -> None:
        """A refunded generation of ``day`` gives its network's place back."""
        if scope is not None:
            self._store.take_daily_usage(day, scope, constants.USAGE_NETWORK_FREE_GENERATIONS, 1)
