"""What an account's plan allows: the app-wide access check, and the helpers routes and services use for the plan.

``enforce_access`` is installed once, as ``FastAPI(dependencies=[...])`` in main.py, so every route runs it before its
own code. It reads the route FastAPI matched (``request.scope["route"]``), looks its rule up in
``config/access_policy.ROUTE_ACCESS`` and refuses what the caller's plan does not allow. A route that is not in the
table is SIGNED_IN for GET and HEAD and members-only for every other method.

The plan is ``request.state.plan`` (middleware/session.py): ``member`` for every account of the cloudflare and dev
modes, the account's plan in clerk mode, and None for a request without an account. Anything that is not ``member``
counts as free: a missing plan never opens a members-only route.
"""

import asyncio
import logging
from dataclasses import dataclass
from typing import Optional, Protocol

from fastapi import HTTPException, Request

from config.access_policy import (
    MEMBERS_ONLY_TEXT,
    ROUTE_ACCESS,
    SAFE_METHODS,
    UNLISTED_CHANGE,
    UNLISTED_READ,
    Feature,
    Level,
    Rule,
)
from config.constants import (
    API_ERROR_IDENTITY_UNAVAILABLE,
    API_ERROR_MEMBERS_ONLY,
    API_ERROR_SIGNED_OUT,
    PLAN_MEMBER,
)
from services.access_service import is_admin
from services.api_errors import ApiError

logger = logging.getLogger(__name__)

NOT_FOUND_DETAIL = "Not Found"  # what FastAPI answers for a path that has no route


@dataclass(frozen=True)
class Account:
    """Who calls, as far as the plan is concerned."""

    user_hash: Optional[str]
    plan: Optional[str]

    @property
    def free(self) -> bool:
        return not is_member(self.plan)


class _ToolUse(Protocol):
    def use_tool(self, account: Account, uses: int = 1) -> None: ...


_credits: Optional[_ToolUse] = None  # services/generation_credits.GenerationCredits, set by main.py


def init_plan_service(credits: _ToolUse) -> None:
    global _credits
    _credits = credits


def is_member(plan: Optional[str]) -> bool:
    return plan == PLAN_MEMBER


def account_of(request: Request) -> Account:
    state = request.state
    return Account(user_hash=getattr(state, "user_hash", None), plan=getattr(state, "plan", None))


def members_only(feature: Optional[Feature] = None) -> ApiError:
    return ApiError(403, MEMBERS_ONLY_TEXT[feature or Feature.TOOL], API_ERROR_MEMBERS_ONLY)


def require_member(plan: Optional[str], feature: Feature) -> None:
    """For services that must refuse a free account themselves, whichever route calls them."""
    if not is_member(plan):
        raise members_only(feature)


def rule_for(method: str, path: Optional[str]) -> Rule:
    """The rule of a route; HEAD reads the GET entry."""
    method = method.upper()
    rule = ROUTE_ACCESS.get((method, path or "")) or (
        ROUTE_ACCESS.get(("GET", path or "")) if method == "HEAD" else None)
    if rule is not None:
        return rule
    if method in SAFE_METHODS:
        return UNLISTED_READ
    logger.warning("No access rule for %s %s: refused to anyone but members", method, path)
    return UNLISTED_CHANGE


async def enforce_access(request: Request) -> None:
    """The app-wide dependency: refuse the request when the caller's plan does not allow the route."""
    route = request.scope.get("route")
    rule = rule_for(request.method, getattr(route, "path", None))
    if rule.level is Level.PUBLIC:
        return
    if rule.level is Level.ADMIN:
        if not is_admin(request):  # nobody else learns that the route exists
            raise HTTPException(status_code=404, detail=NOT_FOUND_DETAIL)
        return
    account = account_of(request)
    if rule.level in (Level.SCENE, Level.MEMBER) and account.plan is None:
        raise ApiError(401, "Sign in to continue.", API_ERROR_SIGNED_OUT)
    if rule.level is Level.MEMBER and account.free:
        raise members_only(rule.feature)
    if rule.metered:
        await _count_tool_use(account)


async def count_tool_uses(request: Request, uses: int) -> None:
    """``uses`` more uses of the audio tools by the caller, for a route that does several at once (one is counted by
    the access check already)."""
    if uses > 0:
        await _count_tool_use(account_of(request), uses)


async def _count_tool_use(account: Account, uses: int = 1) -> None:
    """A free account's daily allowance of audio tools (429 "daily_limit" past it); a member's use is recorded only,
    and a failure to record it never refuses a member."""
    if _credits is None:
        if account.free:
            raise ApiError(503, "The server could not check your plan. Try again in a moment.",
                           API_ERROR_IDENTITY_UNAVAILABLE)
        return
    try:
        await asyncio.to_thread(_credits.use_tool, account, uses)
    except ApiError:
        raise
    except Exception as exc:  # noqa: BLE001 - a free account is refused, a member served
        if account.free:
            logger.exception("Could not count a free account's tool use: %s", exc)
            raise ApiError(503, "The server could not check your plan. Try again in a moment.",
                           API_ERROR_IDENTITY_UNAVAILABLE) from None
        logger.warning("Could not record a member's tool use: %s", exc)
