"""
VisionGuard AI - API authentication (Supabase JWT) and role checks.

Every protected route requires a Supabase access token from a signed-in user
whose `profiles` row is `status = 'active'`. The token can be sent as
`Authorization: Bearer <token>` or, for browser EventSource/<img>/<video>
requests that cannot set headers, as the `access_token` query parameter.

Token verification:
  * Projects using asymmetric JWT signing keys (ES256/RS256, the Supabase
    default for new projects) are verified against the project's JWKS.
  * Projects using the legacy shared secret (HS256) need VG_SUPABASE_JWT_SECRET.

Env vars:
  VG_SUPABASE_URL         https://<project>.supabase.co          (required)
  VG_SUPABASE_ANON_KEY    anon / publishable key, to read profiles (required)
  VG_SUPABASE_JWT_SECRET  legacy HS256 JWT secret                 (optional)
  VG_AUTH_DISABLED        "true" turns all checks off. Local debugging ONLY.
"""

from __future__ import annotations

import asyncio
import hmac
import logging
import os
import time
from dataclasses import dataclass
from typing import Any, Callable, Dict, Optional, Tuple

import httpx
import jwt
from fastapi import Depends, HTTPException, Query, Request, status

logger = logging.getLogger(__name__)

ROLES = ("admin", "manager", "officer", "viewer")
PROFILE_CACHE_SECONDS = 60


@dataclass(frozen=True)
class CurrentUser:
    id: str
    email: str
    name: str
    role: str
    status: str

    @property
    def display_name(self) -> str:
        return self.name or self.email or "Operator"


def _env(name: str) -> str:
    return (os.getenv(name) or "").strip()


def _supabase_url() -> str:
    return (_env("VG_SUPABASE_URL") or _env("SUPABASE_URL")).rstrip("/")


def auth_disabled() -> bool:
    return _env("VG_AUTH_DISABLED").lower() in ("1", "true", "yes")


_DEV_USER = CurrentUser(id="dev", email="dev@localhost", name="Dev (auth disabled)",
                        role="admin", status="active")

# --------------------------------------------------------------------- #
# Token verification                                                     #
# --------------------------------------------------------------------- #

_jwks_client: Optional[jwt.PyJWKClient] = None


def _get_jwks_client() -> jwt.PyJWKClient:
    global _jwks_client
    if _jwks_client is None:
        base = _supabase_url()
        if not base:
            raise RuntimeError("VG_SUPABASE_URL is not configured")
        _jwks_client = jwt.PyJWKClient(
            f"{base}/auth/v1/.well-known/jwks.json", cache_keys=True, lifespan=3600
        )
    return _jwks_client


def verify_token(token: str) -> Dict[str, Any]:
    """Verify a Supabase access token and return its claims. Raises jwt.PyJWTError."""
    header = jwt.get_unverified_header(token)
    alg = header.get("alg")
    options = {"require": ["exp", "sub"]}
    base = _supabase_url()
    issuer = f"{base}/auth/v1" if base else None

    if alg == "HS256":
        secret = _env("VG_SUPABASE_JWT_SECRET")
        if not secret:
            raise jwt.InvalidTokenError("HS256 token but VG_SUPABASE_JWT_SECRET is not set")
        key: Any = secret
        algorithms = ["HS256"]
    elif alg in ("ES256", "RS256"):
        key = _get_jwks_client().get_signing_key_from_jwt(token).key
        algorithms = [alg]
    else:
        raise jwt.InvalidTokenError(f"Unsupported token algorithm: {alg}")

    return jwt.decode(
        token,
        key,
        algorithms=algorithms,
        audience="authenticated",
        issuer=issuer,
        options=options,
        leeway=30,
    )


# --------------------------------------------------------------------- #
# Profile lookup (role + approval status live in public.profiles)        #
# --------------------------------------------------------------------- #

_profile_cache: Dict[str, Tuple[float, CurrentUser]] = {}


async def _fetch_profile(user_id: str, token: str) -> Optional[CurrentUser]:
    cached = _profile_cache.get(user_id)
    if cached and cached[0] > time.time():
        return cached[1]

    base = _supabase_url()
    anon = _env("VG_SUPABASE_ANON_KEY") or _env("SUPABASE_ANON_KEY")
    if not base or not anon:
        raise RuntimeError("VG_SUPABASE_URL / VG_SUPABASE_ANON_KEY are not configured")

    # Read with the user's own token so Supabase RLS applies.
    async with httpx.AsyncClient(timeout=5) as client:
        resp = await client.get(
            f"{base}/rest/v1/profiles",
            params={"id": f"eq.{user_id}", "select": "id,email,name,role,status"},
            headers={"apikey": anon, "Authorization": f"Bearer {token}"},
        )
    resp.raise_for_status()
    rows = resp.json()
    if not rows:
        return None
    row = rows[0]
    user = CurrentUser(
        id=str(row.get("id")),
        email=row.get("email") or "",
        name=row.get("name") or "",
        role=(row.get("role") or "viewer").lower(),
        status=(row.get("status") or "inactive").lower(),
    )
    _profile_cache[user_id] = (time.time() + PROFILE_CACHE_SECONDS, user)
    return user


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def _extract_token(request: Request, access_token: Optional[str]) -> Optional[str]:
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        return header[7:].strip() or None
    return access_token or None


async def authenticate(request: Request, access_token: Optional[str]) -> CurrentUser:
    if auth_disabled():
        return _DEV_USER

    service = _service_principal(request)
    if service is not None:
        return service

    token = _extract_token(request, access_token)
    if not token:
        raise _unauthorized("Not signed in")

    try:
        # JWKS fetches are blocking network calls; keep them off the event loop.
        claims = await asyncio.to_thread(verify_token, token)
    except jwt.ExpiredSignatureError:
        raise _unauthorized("Session expired")
    except (jwt.PyJWTError, RuntimeError) as e:
        logger.warning(f"Rejected token: {e}")
        raise _unauthorized("Invalid session")

    try:
        user = await _fetch_profile(str(claims["sub"]), token)
    except Exception as e:
        logger.error(f"Profile lookup failed: {e}")
        raise HTTPException(status_code=503, detail="Could not verify account")

    if user is None:
        raise HTTPException(status_code=403, detail="No profile for this account")
    if user.status != "active":
        # A disabled account must stop receiving incident push notifications.
        from ..api.push import remove_user_devices
        await remove_user_devices(user.id)
        raise HTTPException(status_code=403, detail="Account is awaiting approval")
    return user


# --------------------------------------------------------------------- #
# Internal services                                                      #
# --------------------------------------------------------------------- #

SERVICE_TOKEN_HEADER = "X-VG-Service-Token"

# Internal containers (e.g. camera capture) act with manager rights: they may
# read and start/stop cameras, but never manage users or settings.
_SERVICE_USER = CurrentUser(id="service", email="", name="VisionGuard internal service",
                            role="manager", status="active")


def _service_principal(request: Request) -> Optional[CurrentUser]:
    """The internal-service identity, if the request carries the shared token."""
    expected = _env("VG_INTERNAL_TOKEN")
    presented = request.headers.get(SERVICE_TOKEN_HEADER, "")
    if not expected or not presented:
        return None
    if hmac.compare_digest(presented.encode(), expected.encode()):
        return _SERVICE_USER
    logger.warning("Rejected request with an invalid internal service token")
    return None


# --------------------------------------------------------------------- #
# FastAPI dependencies                                                   #
# --------------------------------------------------------------------- #

async def get_current_user(
    request: Request,
    access_token: Optional[str] = Query(
        default=None, include_in_schema=False,
        description="Token for clients that cannot send headers (EventSource, <img>)",
    ),
) -> CurrentUser:
    """Any signed-in, approved user."""
    cached = getattr(request.state, "vg_user", None)
    if cached is not None:
        return cached
    user = await authenticate(request, access_token)
    request.state.vg_user = user
    return user


def require_roles(*roles: str) -> Callable[..., Any]:
    """Dependency factory: the user must have one of `roles`."""
    unknown = set(roles) - set(ROLES)
    if unknown:
        raise ValueError(f"Unknown roles: {unknown}")

    async def _check(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
        if user.role not in roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"This action needs one of these roles: {', '.join(roles)}",
            )
        return user

    return _check


# Common role sets
require_admin = require_roles("admin")
require_manager = require_roles("admin", "manager")
require_operator = require_roles("admin", "manager", "officer")


def check_auth_configuration() -> None:
    """Log loudly at startup if auth is off or misconfigured."""
    if auth_disabled():
        logger.warning("!!! VG_AUTH_DISABLED=true: the API is OPEN to anyone on the network !!!")
        return
    missing = [n for n in ("VG_SUPABASE_URL", "VG_SUPABASE_ANON_KEY")
               if not (_env(n) or _env(n.replace("VG_", "")))]
    if missing:
        logger.error(
            f"Auth is enabled but {', '.join(missing)} not set: every protected request "
            "will be rejected. Set them in .env."
        )
