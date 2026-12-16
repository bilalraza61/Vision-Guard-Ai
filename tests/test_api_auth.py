"""
Tests for backend API authentication (backend/app/auth).

Run from the repo root:
    pip install -r backend/requirements.txt pytest
    python -m pytest tests/test_api_auth.py -q
"""

import os
import sys
import time

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "backend"))
sys.path.insert(0, ROOT)

SUPABASE_URL = "https://example.supabase.co"
SECRET = "test-hs256-secret-that-is-long-enough-1234567890"

os.environ["VG_SUPABASE_URL"] = SUPABASE_URL
os.environ["VG_SUPABASE_ANON_KEY"] = "anon"
os.environ["VG_SUPABASE_JWT_SECRET"] = SECRET
os.environ.pop("VG_AUTH_DISABLED", None)

from app import auth  # noqa: E402
from app.auth import CurrentUser, get_current_user, require_operator  # noqa: E402

PROFILES = {
    "u-admin": CurrentUser("u-admin", "a@x.io", "Ada", "admin", "active"),
    "u-officer": CurrentUser("u-officer", "o@x.io", "Omar", "officer", "active"),
    "u-viewer": CurrentUser("u-viewer", "v@x.io", "Vik", "viewer", "active"),
    "u-pending": CurrentUser("u-pending", "p@x.io", "Pat", "admin", "inactive"),
}


@pytest.fixture(autouse=True)
def fake_profiles(monkeypatch):
    async def fake_fetch(user_id, token):
        return PROFILES.get(user_id)

    monkeypatch.setattr(auth, "_fetch_profile", fake_fetch)
    monkeypatch.delenv("VG_AUTH_DISABLED", raising=False)


def hs_token(sub, *, secret=SECRET, exp_in=3600, aud="authenticated",
             iss=f"{SUPABASE_URL}/auth/v1"):
    now = int(time.time())
    return jwt.encode(
        {"sub": sub, "aud": aud, "iss": iss, "iat": now, "exp": now + exp_in, "role": "authenticated"},
        secret,
        algorithm="HS256",
    )


@pytest.fixture
def client():
    app = FastAPI()

    @app.get("/me")
    async def me(user: CurrentUser = Depends(get_current_user)):
        return {"id": user.id, "role": user.role}

    @app.post("/act")
    async def act(user: CurrentUser = Depends(require_operator)):
        return {"ok": True, "by": user.display_name}

    return TestClient(app)


def bearer(t):
    return {"Authorization": f"Bearer {t}"}


# ------------------------------------------------------------ token checks --

def test_no_token_is_rejected(client):
    assert client.get("/me").status_code == 401


def test_valid_token_is_accepted(client):
    r = client.get("/me", headers=bearer(hs_token("u-officer")))
    assert r.status_code == 200
    assert r.json() == {"id": "u-officer", "role": "officer"}


def test_query_param_token_is_accepted(client):
    r = client.get("/me", params={"access_token": hs_token("u-viewer")})
    assert r.status_code == 200


def test_expired_token_is_rejected(client):
    r = client.get("/me", headers=bearer(hs_token("u-officer", exp_in=-3600)))
    assert r.status_code == 401
    assert r.json()["detail"] == "Session expired"


def test_wrong_secret_is_rejected(client):
    r = client.get("/me", headers=bearer(hs_token("u-admin", secret="x" * 48)))
    assert r.status_code == 401


def test_wrong_audience_is_rejected(client):
    r = client.get("/me", headers=bearer(hs_token("u-admin", aud="anon")))
    assert r.status_code == 401


def test_wrong_issuer_is_rejected(client):
    r = client.get("/me", headers=bearer(hs_token("u-admin", iss="https://evil.example/auth/v1")))
    assert r.status_code == 401


def test_unsigned_token_is_rejected(client):
    now = int(time.time())
    forged = jwt.encode({"sub": "u-admin", "aud": "authenticated", "exp": now + 60},
                        key=None, algorithm="none")
    assert client.get("/me", headers=bearer(forged)).status_code == 401


def test_garbage_token_is_rejected(client):
    assert client.get("/me", headers=bearer("not.a.jwt")).status_code == 401


def test_old_admin_token_format_is_rejected(client):
    # The removed VG_ADMIN_JWT_SECRET tokens had no aud/iss and used another secret.
    old = jwt.encode({"role": "admin", "exp": int(time.time()) + 60},
                     "visionguard-dev-secret-change-me", algorithm="HS256")
    assert client.get("/me", headers=bearer(old)).status_code == 401


# ------------------------------------------------------- profile / roles --

def test_pending_account_is_forbidden(client):
    r = client.get("/me", headers=bearer(hs_token("u-pending")))
    assert r.status_code == 403


def test_unknown_profile_is_forbidden(client):
    r = client.get("/me", headers=bearer(hs_token("u-ghost")))
    assert r.status_code == 403


def test_viewer_cannot_act(client):
    r = client.post("/act", headers=bearer(hs_token("u-viewer")))
    assert r.status_code == 403


def test_officer_can_act_and_name_comes_from_profile(client):
    r = client.post("/act", headers=bearer(hs_token("u-officer")))
    assert r.status_code == 200
    assert r.json()["by"] == "Omar"


def test_profile_lookup_failure_fails_closed(client, monkeypatch):
    async def broken(user_id, token):
        raise RuntimeError("supabase down")

    monkeypatch.setattr(auth, "_fetch_profile", broken)
    r = client.get("/me", headers=bearer(hs_token("u-admin")))
    assert r.status_code == 503


def test_auth_disabled_flag(client, monkeypatch):
    monkeypatch.setenv("VG_AUTH_DISABLED", "true")
    assert client.get("/me").status_code == 200


# ------------------------------------------------ internal service token --

SERVICE_TOKEN = "internal-service-token-for-tests-0123456789"


def service(token=SERVICE_TOKEN):
    return {auth.SERVICE_TOKEN_HEADER: token}


def test_service_token_acts_as_manager(client, monkeypatch):
    monkeypatch.setenv("VG_INTERNAL_TOKEN", SERVICE_TOKEN)
    r = client.get("/me", headers=service())
    assert r.status_code == 200
    assert r.json() == {"id": "service", "role": "manager"}
    assert client.post("/act", headers=service()).status_code == 200


def test_service_cannot_do_admin_things(client, monkeypatch):
    monkeypatch.setenv("VG_INTERNAL_TOKEN", SERVICE_TOKEN)
    app = client.app

    @app.get("/admin-only")
    async def admin_only(user: CurrentUser = Depends(auth.require_admin)):
        return {"ok": True}

    assert client.get("/admin-only", headers=service()).status_code == 403


def test_wrong_service_token_is_rejected(client, monkeypatch):
    monkeypatch.setenv("VG_INTERNAL_TOKEN", SERVICE_TOKEN)
    assert client.get("/me", headers=service("wrong-token")).status_code == 401


def test_service_token_unusable_when_not_configured(client, monkeypatch):
    monkeypatch.delenv("VG_INTERNAL_TOKEN", raising=False)
    assert client.get("/me", headers=service("")).status_code == 401
    assert client.get("/me", headers=service("anything")).status_code == 401


# --------------------------------------------- asymmetric (JWKS) tokens --

def test_es256_token_via_jwks(client, monkeypatch):
    private_key = ec.generate_private_key(ec.SECP256R1())
    other_key = ec.generate_private_key(ec.SECP256R1())

    class FakeJwks:
        def get_signing_key_from_jwt(self, token):
            return type("K", (), {"key": private_key.public_key()})()

    monkeypatch.setattr(auth, "_get_jwks_client", lambda: FakeJwks())
    now = int(time.time())
    claims = {"sub": "u-admin", "aud": "authenticated", "iss": f"{SUPABASE_URL}/auth/v1",
              "exp": now + 600}

    good = jwt.encode(claims, private_key, algorithm="ES256", headers={"kid": "k1"})
    assert client.get("/me", headers=bearer(good)).status_code == 200

    forged = jwt.encode(claims, other_key, algorithm="ES256", headers={"kid": "k1"})
    assert client.get("/me", headers=bearer(forged)).status_code == 401


# ------------------------------------------------- every route protected --

# Routes that are intentionally reachable without signing in.
PUBLIC_ROUTES = {
    ("GET", "/"),
    ("GET", "/health"),
    ("GET", "/metrics"),  # Prometheus scrape (no incident data)
    # Public incident links carry their own per-event token:
    ("GET", "/events/{event_id}/public"),
    ("PUT", "/events/{event_id}/public/acknowledge"),
    ("PUT", "/events/{event_id}/public/resolve"),
    ("POST", "/events/{event_id}/public/notes"),
}

DOC_ROUTES = {"/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json"}


def _dependency_calls(dependant):
    for dep in dependant.dependencies:
        yield dep.call
        yield from _dependency_calls(dep)


def test_every_route_requires_auth():
    pytest.importorskip("asyncpg")
    pytest.importorskip("prometheus_fastapi_instrumentator")
    import main  # backend/main.py

    from app.api.detections import media_access

    guards = {get_current_user, media_access}
    unprotected = []
    for route in main.app.routes:
        path = getattr(route, "path", "")
        if path in DOC_ROUTES or not hasattr(route, "dependant"):
            continue
        for method in sorted(getattr(route, "methods", None) or {"GET"}):
            if method in ("HEAD", "OPTIONS") or (method, path) in PUBLIC_ROUTES:
                continue
            calls = set(_dependency_calls(route.dependant))
            # require_roles(...) wraps get_current_user, which shows up as a sub-dependency.
            if not (calls & guards):
                unprotected.append(f"{method} {path}")

    assert unprotected == [], f"Routes without authentication: {unprotected}"
