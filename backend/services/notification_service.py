"""The two emails of the accounts, built from the database and sent by services/email_service.py.

* ``access_requested``: a free account sent a new or changed access request: every administrator (``ADMIN_EMAILS``)
  gets the person's email, name, message and the link to the administration page, with the person as Reply-To. At
  most one such email per account in ACCESS_REQUEST_NOTIFY_INTERVAL_S, however often the message changes (the day is
  claimed in the database, so a restart does not reset it); the request itself is always stored.
* ``became_member``: an administrator raised a free account to a full account: its user is told what that opens. It
  reads the account as it is now, so a blocked or deleting account, a reserved address and an unknown account get
  nothing. An account raised automatically at sign-in (member email domains) gets no email: the person is signed in
  and sees the full account at once.

Both block briefly on SQLite (call them in a thread) and never raise for a failed email.
"""

from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from typing import Callable

from config.constants import (
    ACCESS_REQUEST_NOTIFY_INTERVAL_S,
    ADMIN_PAGE_PATH,
    CONTACT_EMAIL,
    PLAN_MEMBER,
    RESERVED_EMAIL_SUFFIXES,
    USER_STATUS_ACTIVE,
)
from services.access_service import admin_emails
from services.email_service import EmailService, site_url
from services.metadata_store import MetadataStore

logger = logging.getLogger(__name__)

SUBJECT_ACCESS_REQUEST = "Access request: {email}"
SUBJECT_BECAME_MEMBER = "Your Sound is blue account is now a full account"
NO_MESSAGE = "(no message)"
_DATE_FORMAT = "%Y-%m-%d %H:%M UTC"

_ACCESS_REQUEST_BODY = """{email} asked for a full account on Sound is blue.

Email: {email}
{name_line}Account created: {created}

Message:
{message}

Review and grant it: {admin_url}

Reply to this email to answer the person directly.
"""

_BECAME_MEMBER_BODY = """Hello {name},

Your Sound is blue account is now a full account. It opens model import (.3dm, .obj, .stl, .glb, .ply), room
acoustics simulations and all the other tools.

Open Sound is blue: {site}/

Questions? Write to {contact}.
"""


def _format_time(iso: str) -> str:
    try:
        return datetime.fromisoformat(iso).astimezone(timezone.utc).strftime(_DATE_FORMAT)
    except ValueError:
        return iso


class NotificationService:
    def __init__(self, emails: EmailService, store: MetadataStore, clock: Callable[[], float] = time.time) -> None:
        self._emails = emails
        self._store = store
        self._clock = clock

    def _iso(self, seconds: float) -> str:
        return datetime.fromtimestamp(seconds, timezone.utc).isoformat()

    def access_requested(self, user_hash: str, message: str) -> None:
        """Tell the administrators about a new or changed request, unless this account was announced today."""
        admins = sorted(admin_emails())
        user = self._store.get_user(user_hash)
        if not admins or user is None or not self._emails.enabled:
            return
        now = self._clock()
        cutoff = self._iso(now - ACCESS_REQUEST_NOTIFY_INTERVAL_S)
        if not self._store.claim_access_notification(user_hash, self._iso(now), cutoff):
            return
        body = _ACCESS_REQUEST_BODY.format(
            email=user["email"], name_line=f"Name: {user['display_name']}\n" if user["display_name"] else "",
            created=_format_time(user["created_at"]),
            message=message.strip() or NO_MESSAGE, admin_url=site_url() + ADMIN_PAGE_PATH)
        self._emails.send(admins, SUBJECT_ACCESS_REQUEST.format(email=user["email"]), body, reply_to=user["email"])

    def became_member(self, user_hash: str) -> None:
        """Tell a user their account is a full account now (nothing for an account that is not an active member)."""
        user = self._store.get_user(user_hash)
        if (user is None or user["plan"] != PLAN_MEMBER or user["status"] != USER_STATUS_ACTIVE
                or user["email"].endswith(RESERVED_EMAIL_SUFFIXES)):
            return
        body = _BECAME_MEMBER_BODY.format(name=user["display_name"] or user["email"], site=site_url(),
                                          contact=CONTACT_EMAIL)
        self._emails.send([user["email"]], SUBJECT_BECAME_MEMBER, body)
