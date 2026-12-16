"""A fake Clerk for tests: an RSA key pair made here, its JWKS, session tokens, users and Svix-signed webhooks.

Nothing leaves the process: the JWKS download (``PyJWKClient.fetch_data``) and the user and session lookups
(``clerk_service.fetch_user``, ``clerk_service.fetch_session``) are replaced, so every other check (signature, issuer,
claims) runs for real. A token made here names a session Clerk holds active, unless the test changes ``sessions``.
"""

import base64
import hashlib
import hmac
import json
import time
import uuid
from typing import Optional

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from jwt.algorithms import RSAAlgorithm

from services import clerk_service
from services.clerk_service import ClerkSession, ClerkUser

ISSUER = "https://clerk.example.test"
ORIGIN = "https://app.example.test"
OTHER_ORIGIN = "https://evil.example.test"
SECRET_KEY = "sk_test_never_printed_0123456789"
PUBLISHABLE_KEY = "pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA"
WEBHOOK_KEY = b"0123456789abcdef0123456789abcdef"
WEBHOOK_SECRET = "whsec_" + base64.b64encode(WEBHOOK_KEY).decode()
KID = "test-key"


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def new_rsa_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


class FakeClerk:
    def __init__(self) -> None:
        self.key = new_rsa_key()
        jwk = json.loads(RSAAlgorithm.to_jwk(self.key.public_key()))
        jwk.update(kid=KID, use="sig", alg="RS256")
        self.jwks = {"keys": [jwk]}
        self.users: dict[str, ClerkUser] = {}
        self.sessions: dict[str, ClerkSession] = {}
        self.fetches = 0
        self.unavailable = False

    # ── setup ────────────────────────────────────────────────────────────
    def install(self, monkeypatch) -> "FakeClerk":
        monkeypatch.setenv("AUTH_MODE", "clerk")
        monkeypatch.setenv("CLERK_ISSUER", ISSUER)
        monkeypatch.setenv("CLERK_SECRET_KEY", SECRET_KEY)
        monkeypatch.setenv("CLERK_PUBLISHABLE_KEY", PUBLISHABLE_KEY)
        monkeypatch.setenv("CLERK_AUTHORIZED_PARTIES", f"{ORIGIN}, http://localhost:3000")
        monkeypatch.setenv("CLERK_WEBHOOK_SECRET", WEBHOOK_SECRET)
        monkeypatch.setattr(jwt.PyJWKClient, "fetch_data", lambda _client: self.jwks)
        monkeypatch.setattr(clerk_service, "_jwks_clients", {})
        monkeypatch.setattr(clerk_service, "fetch_user", self.fetch_user)
        monkeypatch.setattr(clerk_service, "fetch_session", self.fetch_session)
        return self

    async def fetch_user(self, subject: str) -> Optional[ClerkUser]:
        self.fetches += 1
        if self.unavailable:
            raise clerk_service.ClerkUnavailable("down")
        return self.users.get(subject)

    async def fetch_session(self, session_id: str) -> Optional[ClerkSession]:
        if self.unavailable:
            raise clerk_service.ClerkUnavailable("down")
        return self.sessions.get(session_id)

    def add_user(self, subject: str, email: Optional[str], *, verified: bool = True, name: Optional[str] = None):
        self.users[subject] = ClerkUser(email=email if verified else None, display_name=name)

    # ── tokens ───────────────────────────────────────────────────────────
    def claims(self, subject: str = "user_alice", session: str = "sess_alice", **overrides) -> dict:
        now = int(time.time())
        claims = {"iss": ISSUER, "sub": subject, "sid": session, "azp": ORIGIN, "iat": now, "nbf": now - 5,
                  "exp": now + 60, "fva": [0, -1]}
        claims.update(overrides)
        return {k: v for k, v in claims.items() if v is not None}  # None drops a claim

    def token(self, subject: str = "user_alice", session: str = "sess_alice", *, key=None, kid: str = KID,
              **overrides) -> str:
        self.sessions.setdefault(session, ClerkSession(user_id=subject, status="active"))
        return jwt.encode(self.claims(subject, session, **overrides), key or self.key, algorithm="RS256",
                          headers={"kid": kid})

    def public_pem(self) -> bytes:
        return self.key.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)


def unsigned_token(claims: dict, alg: str, secret: bytes = b"") -> str:
    """A token PyJWT would refuse to make: ``alg: none``, or HS256 keyed with a public key (algorithm confusion)."""
    header = _b64(json.dumps({"alg": alg, "kid": KID, "typ": "JWT"}).encode())
    payload = _b64(json.dumps(claims).encode())
    signing_input = f"{header}.{payload}".encode()
    signature = b"" if alg == "none" else hmac.new(secret, signing_input, hashlib.sha256).digest()
    return f"{header}.{payload}.{_b64(signature)}"


def webhook(event_type: str, data: dict, *, msg_id: Optional[str] = None, timestamp: Optional[int] = None,
            key: bytes = WEBHOOK_KEY, body: Optional[bytes] = None) -> tuple[bytes, dict]:
    """Body and Svix headers of a signed Clerk event."""
    body = body if body is not None else json.dumps({"type": event_type, "data": data, "object": "event"}).encode()
    msg_id = msg_id or f"msg_{uuid.uuid4().hex}"
    timestamp = int(time.time()) if timestamp is None else timestamp
    signed = f"{msg_id}.{timestamp}.".encode() + body
    signature = base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest()).decode()
    return body, {"svix-id": msg_id, "svix-timestamp": str(timestamp), "svix-signature": f"v1,{signature}",
                  "content-type": "application/json"}


def clerk_user_payload(subject: str, email: str, *, status: str = "verified", first: str = "Alice",
                       last: str = "Liddell") -> dict:
    """A user as Clerk's API and its webhooks describe it."""
    return {
        "id": subject, "first_name": first, "last_name": last, "username": None,
        "primary_email_address_id": "idn_1",
        "email_addresses": [
            {"id": "idn_0", "email_address": "old@example.com", "verification": {"status": "verified"}},
            {"id": "idn_1", "email_address": email, "verification": {"status": status}},
        ],
    }
