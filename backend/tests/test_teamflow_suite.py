import hashlib
import hmac
import json
import pytest
from app.core.security import (
    create_access_token,
    create_refresh_token,
    generate_api_key,
    hash_api_key,
    hash_password,
    verify_password,
)
from app.organizations.models import ROLE_PERMISSIONS
from app.webhooks.worker import compute_hmac_signature
from uuid import uuid4


def test_argon2_password_hashing_and_verification():
    raw_password = "CorrectHorseBatteryStaple!99"
    hashed = hash_password(raw_password)
    assert hashed != raw_password
    assert hashed.startswith("$argon2")
    assert verify_password(raw_password, hashed) is True
    assert verify_password("WrongPassword123!", hashed) is False


def test_refresh_token_is_hashed_not_plaintext():
    raw_rt, rt_hash = create_refresh_token()
    assert raw_rt.startswith("tf_rt_")
    assert rt_hash != raw_rt
    assert len(rt_hash) == 64
    assert hashlib.sha256(raw_rt.encode("utf-8")).hexdigest() == rt_hash


def test_api_key_generation_and_sha256_hashing():
    raw_key, prefix, key_hash = generate_api_key()
    assert raw_key.startswith("tf_live_")
    assert prefix == raw_key[:16]
    assert key_hash == hash_api_key(raw_key)
    assert raw_key not in key_hash


def test_rbac_role_permission_hierarchy():
    assert "project:delete" in ROLE_PERMISSIONS["OWNER"]
    assert "project:delete" in ROLE_PERMISSIONS["ADMIN"]
    assert "project:delete" not in ROLE_PERMISSIONS["MEMBER"]
    assert "project:create" in ROLE_PERMISSIONS["MEMBER"]
    assert "project:create" not in ROLE_PERMISSIONS["VIEWER"]
    assert "project:read" in ROLE_PERMISSIONS["VIEWER"]
    assert "audit:read" not in ROLE_PERMISSIONS["MEMBER"]
    assert "audit:read" in ROLE_PERMISSIONS["OWNER"]


def test_webhook_hmac_sha256_signature_verification():
    signing_secret = "whsec_test_secret_key_12345"
    event_payload = {
        "id": "evt_101",
        "type": "task.completed",
        "created_at": "2026-10-08T00:00:00Z",
        "data": {"task_id": "t_1", "status": "DONE"},
    }
    body_bytes = json.dumps(event_payload, separators=(",", ":")).encode("utf-8")
    sig_header = compute_hmac_signature(signing_secret, body_bytes)

    expected = hmac.new(signing_secret.encode("utf-8"), body_bytes, hashlib.sha256).hexdigest()
    assert sig_header == f"sha256={expected}"


@pytest.mark.asyncio
async def test_liveness_health_endpoint(client):
    resp = await client.get("/health/live")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}
    assert "X-Request-ID" in resp.headers


@pytest.mark.asyncio
async def test_unauthenticated_request_returns_401_structured_error(client):
    resp = await client.get(f"/projects/{uuid4()}")
    assert resp.status_code == 401
    body = resp.json()
    assert "error" in body
    assert body["error"]["code"] == "UNAUTHORIZED"
    assert "request_id" in body["error"]


@pytest.mark.asyncio
async def test_pagination_limit_above_100_rejected(client):
    from app.auth.dependencies import TenantContext, get_current_tenant_context
    from app.main import app
    org_id = uuid4()
    user_id = uuid4()
    app.dependency_overrides[get_current_tenant_context] = lambda: TenantContext(
        user_id=user_id,
        email="dev@teamflow.io",
        organization_id=org_id,
        role="OWNER",
    )
    try:
        token = create_access_token(user_id, "dev@teamflow.io")
        resp = await client.get(
            "/projects?page=1&limit=1000000",
            headers={
                "Authorization": f"Bearer {token}",
                "X-Organization-ID": str(org_id),
            },
        )
        assert resp.status_code == 422
        assert resp.json()["error"]["code"] == "VALIDATION_ERROR"
    finally:
        app.dependency_overrides.clear()


def test_aiven_url_ssl_translation():
    from app.core.config import Settings
    custom_settings = Settings(
        DATABASE_URL="postgres://avnadmin:testpass123@pg-test-aivencloud.com:12345/defaultdb?sslmode=require"
    )
    assert custom_settings.async_database_url == (
        "postgresql+asyncpg://avnadmin:testpass123@pg-test-aivencloud.com:12345/defaultdb?ssl=require"
    )
    assert custom_settings.sync_database_url == (
        "postgresql+psycopg2://avnadmin:testpass123@pg-test-aivencloud.com:12345/defaultdb?sslmode=require"
    )


def test_alembic_metadata_contains_all_models():
    from app.core.database import Base
    import app.auth.models  # noqa: F401
    import app.organizations.models  # noqa: F401
    import app.projects.models  # noqa: F401
    import app.tasks.models  # noqa: F401
    import app.api_keys.models  # noqa: F401
    import app.webhooks.models  # noqa: F401
    import app.usage.models  # noqa: F401
    import app.audit.models  # noqa: F401

    table_names = set(Base.metadata.tables.keys())
    expected_tables = {
        "users",
        "refresh_tokens",
        "organizations",
        "organization_members",
        "projects",
        "tasks",
        "api_keys",
        "webhooks",
        "webhook_deliveries",
        "usage_records",
        "audit_logs",
    }
    assert expected_tables.issubset(table_names)


@pytest.mark.asyncio
async def test_readiness_check_graceful_with_optional_redis(client):
    from unittest.mock import AsyncMock
    from app.core.database import get_db
    from app.main import app

    mock_db = AsyncMock()
    mock_db.execute.return_value = None
    app.dependency_overrides[get_db] = lambda: mock_db

    try:
        resp = await client.get("/health/ready")
        assert resp.status_code == 200
        data = resp.json()
        assert data["database"] == "ok"
        assert data["redis"] in ("ok", "disabled", "unreachable")
        assert data["status"] == "ok"
    finally:
        app.dependency_overrides.clear()


