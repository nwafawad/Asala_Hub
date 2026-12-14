import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core import middleware
from app.core.config import Settings
from app.scripts import seed_admin


def production(**changes):
    values = dict(ENVIRONMENT="production", ALLOWED_HOSTS="https://lms.example.org",
                  DATABASE_URL="postgresql://asala:disposable@localhost/test",
                  JWT_SECRET_KEY="test-only-" * 5)
    return Settings(_env_file=None, **{**values, **changes})


@pytest.mark.parametrize("bad", [
    {"ALLOWED_HOSTS": origin} for origin in
    ("*", "", "https://*.vercel.app", "https://app.example.org/path", "http://app.example.org")
] + [
    {"DATABASE_URL": "postgresql://postgres:postgres@db/asalahub"},
    {"JWT_SECRET_KEY": "CHANGE_THIS_TO_A_COMPLEX_SECRET_IN_PRODUCTION"},
    {"JWT_SECRET_KEY": "asala_hub_prod_secret_key_928374928374"},
    {"CAMPUS_MODE": True, "CLOUD_SYNC_ENDPOINT": "http://example.org/sync/campus"},
])
def test_production_rejects_defaults(bad):
    with pytest.raises(ValidationError) as exc:
        production(**bad)
    assert "disposable" not in str(exc.value)


def test_production_refuses_default_seed(monkeypatch):
    monkeypatch.setattr(seed_admin, "settings", production())
    monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
    with pytest.raises(RuntimeError, match="ADMIN_PASSWORD"):
        seed_admin.seed_admin_and_users()


def test_exact_cors_origins(monkeypatch):
    app = FastAPI()
    monkeypatch.setattr(middleware, "settings", production())
    middleware.setup_cors(app)
    with TestClient(app) as client:
        for origin, status in [("https://lms.example.org", 200), ("https://other.vercel.app", 400)]:
            res = client.options("/", headers={"Origin": origin, "Access-Control-Request-Method": "POST"})
            assert res.status_code == status
            assert res.headers.get("access-control-allow-origin") == (origin if status == 200 else None)
