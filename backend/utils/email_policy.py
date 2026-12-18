"""What an email address says about an account: a throwaway domain (refused at sign-up) or a member domain (a full
account). Stateless; ``AuthSessionService`` applies both.

A domain matches a listed one when it is that domain or a subdomain of it (``student.ethz.ch`` for ``ethz.ch``), never
a longer name that merely ends in the same letters (``notethz.ch``) or has it inside (``ethz.ch.evil.com``).
"""

from functools import lru_cache
from typing import Iterable, Optional

from config import constants


def email_domain(email: str) -> str:
    """The lower-case domain of an address (the part after the last ``@``), "" when there is none."""
    _, at, domain = (email or "").strip().lower().rpartition("@")
    return domain.strip(".") if at else ""


def _suffixes(domain: str) -> Iterable[str]:
    """``a.b.c`` -> ``a.b.c``, ``b.c``, ``c``."""
    labels = domain.split(".")
    return (".".join(labels[i:]) for i in range(len(labels)))


def _matches(email: str, listed: Iterable[str]) -> bool:
    domain = email_domain(email)
    if not domain:
        return False
    domains = listed if isinstance(listed, frozenset) else frozenset(listed)
    return any(suffix in domains for suffix in _suffixes(domain))


@lru_cache(maxsize=1)
def disposable_domains() -> frozenset[str]:
    """The vendored list of throwaway domains (config/disposable_email_domains.txt), read once."""
    domains = set()
    with open(constants.DISPOSABLE_EMAIL_DOMAINS_FILE, encoding="utf-8") as handle:
        for line in handle:
            entry = line.strip().lower()
            if entry and not entry.startswith("#"):
                domains.add(entry)
    return frozenset(domains)


def is_disposable_email(email: str) -> bool:
    return _matches(email, disposable_domains())


def is_member_email(email: Optional[str], domains: Optional[Iterable[str]] = None) -> bool:
    """The address is at one of the member domains (default ``MEMBER_EMAIL_DOMAINS``) or a subdomain of one, and not
    at an excluded one (``MEMBER_EMAIL_EXCLUDED_DOMAINS``: mailing-list hosts) or a subdomain of that."""
    if not email:
        return False
    if _matches(email, frozenset(constants.MEMBER_EMAIL_EXCLUDED_DOMAINS)):
        return False
    return _matches(email, frozenset(constants.MEMBER_EMAIL_DOMAINS if domains is None else domains))
