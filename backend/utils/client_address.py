"""The address of the client that sent a request, for per-client rate limits, and whether it is this computer."""

import ipaddress

from config.constants import CLIENT_IP_HEADER, CLOUDFLARE_REQUEST_HEADERS, LOCAL_HOST_NAMES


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


def _host_name(host_header: str) -> str:
    """The name of a Host header without its port: "localhost", "127.0.0.1", "[::1]"."""
    host = host_header.strip().lower()
    if host.startswith("["):
        return host[: host.find("]") + 1] if "]" in host else host
    return host.rsplit(":", 1)[0] if host.count(":") == 1 else host


def request_is_local(request) -> bool:
    """A request of this computer to this computer: the peer is a loopback address, the Host a loopback name, and no
    Cloudflare header says it came through the tunnel (whose connector also connects from loopback)."""
    peer = request.client.host if request.client else ""
    if not _is_loopback(peer):
        return False
    if _host_name(request.headers.get("host") or "") not in LOCAL_HOST_NAMES:
        return False
    return not any(name in request.headers for name in CLOUDFLARE_REQUEST_HEADERS)
