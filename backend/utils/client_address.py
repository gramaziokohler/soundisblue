"""The address of the client that sent a request, for per-client rate limits."""

import ipaddress

from config.constants import CLIENT_IP_HEADER


def _is_loopback(host: str) -> bool:
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def client_ip(request) -> str:
    """The visitor's address: ``CF-Connecting-IP`` only when the direct peer is this machine (nginx or the Cloudflare
    tunnel connector, which set it), else the peer itself, because anyone else can send that header."""
    peer = request.client.host if request.client else ""
    if _is_loopback(peer):
        forwarded = (request.headers.get(CLIENT_IP_HEADER) or "").strip()
        if forwarded:
            return forwarded
    return peer or "unknown"
