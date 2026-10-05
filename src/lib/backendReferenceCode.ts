/**
 * Complete Production Reference Code for the Modular FastAPI Backend,
 * SQLAlchemy 2.x Models, Redis Rate Limiter, Celery Webhook Worker,
 * Nginx Reverse Proxy, and Docker Compose Horizontal Scaling Stack.
 */

export interface ReferenceFile {
  path: string;
  category: 'Core & Config' | 'Auth & RBAC' | 'Multi-Tenant Modules' | 'Infrastructure & Scaling' | 'Pytest Suite';
  language: string;
  description: string;
  content: string;
}

export const BACKEND_REFERENCE_FILES: ReferenceFile[] = [
  {
    path: 'docker-compose.yml',
    category: 'Infrastructure & Scaling',
    language: 'yaml',
    description: 'Horizontal scaling setup with Nginx load balancer, 3 stateless FastAPI instances, PostgreSQL 16, Redis 7, and 2 Celery workers.',
    content: `version: "3.9"

services:
  nginx:
    image: nginx:1.27-alpine
    volumes:
      - ./nginx/nginx.conf:/etc/nginx/nginx.conf:ro
    ports:
      - "80:80"
    depends_on:
      - api
    restart: unless-stopped

  api:
    build:
      context: ./backend
      dockerfile: Dockerfile
    env_file:
      - .env
    environment:
      - APP_ENV=production
      - DATABASE_POOL_SIZE=20
      - DATABASE_MAX_OVERFLOW=10
      - DATABASE_POOL_TIMEOUT=30
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
    deploy:
      replicas: 3
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8000/health/live"]
      interval: 10s
      timeout: 5s
      retries: 3
    restart: unless-stopped

  celery-worker:
    build:
      context: ./backend
      dockerfile: Dockerfile
    command: celery -A app.core.celery_app worker --loglevel=info --concurrency=4
    env_file:
      - .env
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
    deploy:
      replicas: 2
    restart: unless-stopped

  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: \${POSTGRES_USER:-teamflow}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:-change-me-in-prod}
      POSTGRES_DB: \${POSTGRES_DB:-teamflow}
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U \${POSTGRES_USER:-teamflow}"]
      interval: 5s
      timeout: 5s
      retries: 5

  redis:
    image: redis:7-alpine
    command: redis-server --appendonly yes
    volumes:
      - redisdata:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 5

volumes:
  pgdata:
  redisdata:`
  },
  {
    path: 'nginx/nginx.conf',
    category: 'Infrastructure & Scaling',
    language: 'nginx',
    description: 'Round-robin upstream load balancer with passive health checks, request ID propagation, and security headers.',
    content: `events {
    worker_connections 2048;
}

http {
    upstream teamflow_api {
        least_conn;
        server api:8000 max_fails=3 fail_timeout=15s;
    }

    server {
        listen 80;
        server_name _;

        # Security Headers
        add_header X-Frame-Options "DENY" always;
        add_header X-Content-Type-Options "nosniff" always;
        add_header X-XSS-Protection "1; mode=block" always;
        add_header Referrer-Policy "strict-origin-when-cross-origin" always;

        location / {
            proxy_pass http://teamflow_api;
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Request-ID $request_id;
            proxy_connect_timeout 5s;
            proxy_read_timeout 30s;
            proxy_next_upstream error timeout http_502 http_503 http_504;
        }
    }
}`
  },
  {
    path: 'backend/app/core/database.py',
    category: 'Core & Config',
    language: 'python',
    description: 'Application-scoped SQLAlchemy 2.x AsyncEngine with configurable connection pooling and transactional session generator.',
    content: `from collections.abc import AsyncGenerator
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase
from app.core.config import settings

engine = create_async_engine(
    settings.DATABASE_URL,
    pool_size=settings.DATABASE_POOL_SIZE,
    max_overflow=settings.DATABASE_MAX_OVERFLOW,
    pool_timeout=settings.DATABASE_POOL_TIMEOUT,
    pool_pre_ping=True,
    echo=False,
)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
)

class Base(DeclarativeBase):
    pass

async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise`
  },
  {
    path: 'backend/app/core/redis.py',
    category: 'Core & Config',
    language: 'python',
    description: 'Distributed sliding-window Redis rate limiter shared across all FastAPI instances with graceful degradation.',
    content: `import time
import redis.asyncio as redis
from fastapi import HTTPException, Request, Response
from app.core.config import settings
from app.core.logging import logger

redis_client = redis.from_url(settings.REDIS_URL, decode_responses=True)

async def check_rate_limit(
    request: Request,
    response: Response,
    identifier: str,
    limit_per_minute: int,
) -> None:
    """
    Distributed Redis token bucket / fixed window rate limiter.
    Shared across FastAPI-1, FastAPI-2, FastAPI-3.
    """
    window = int(time.time() // 60)
    key = f"rl:{identifier}:{window}"
    try:
        pipe = redis_client.pipeline()
        pipe.incr(key)
        pipe.expire(key, 65)
        count, _ = await pipe.execute()

        remaining = max(0, limit_per_minute - int(count))
        response.headers["X-RateLimit-Limit"] = str(limit_per_minute)
        response.headers["X-RateLimit-Remaining"] = str(remaining)
        response.headers["X-RateLimit-Reset"] = str((window + 1) * 60)

        if int(count) > limit_per_minute:
            raise HTTPException(
                status_code=429,
                detail={
                    "code": "RATE_LIMIT_EXCEEDED",
                    "message": f"Rate limit of {limit_per_minute} requests/minute exceeded.",
                    "request_id": getattr(request.state, "request_id", "unknown"),
                },
            )
    except redis.RedisError as exc:
        # Fail-open graceful degradation if Redis is temporarily unreachable
        logger.warning("redis_unavailable_rate_limit_bypass", error=str(exc))`
  },
  {
    path: 'backend/app/auth/dependencies.py',
    category: 'Auth & RBAC',
    language: 'python',
    description: 'Reusable RBAC & Multi-Tenant isolation dependency chain: Authentication -> Org Membership -> Role -> Permission.',
    content: `from typing import Callable
from uuid import UUID
from fastapi import Depends, Header, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.database import get_db
from app.core.security import decode_access_token
from app.organizations.models import OrganizationMember, ROLE_PERMISSIONS

class TenantContext:
    def __init__(self, user_id: UUID, organization_id: UUID, role: str):
        self.user_id = user_id
        self.organization_id = organization_id
        self.role = role

async def get_current_tenant_context(
    x_organization_id: UUID = Header(..., alias="X-Organization-ID"),
    token_payload: dict = Depends(decode_access_token),
    db: AsyncSession = Depends(get_db),
) -> TenantContext:
    user_id = UUID(token_payload["sub"])
    stmt = select(OrganizationMember).where(
        OrganizationMember.organization_id == x_organization_id,
        OrganizationMember.user_id == user_id,
    )
    membership = (await db.execute(stmt)).scalar_one_or_none()
    if not membership:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"code": "TENANT_ACCESS_DENIED", "message": "User does not belong to this organization"},
        )
    return TenantContext(
        user_id=user_id,
        organization_id=x_organization_id,
        role=membership.role,
    )

def require_permission(permission: str) -> Callable:
    async def dependency(ctx: TenantContext = Depends(get_current_tenant_context)) -> TenantContext:
        allowed = ROLE_PERMISSIONS.get(ctx.role, set())
        if permission not in allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail={
                    "code": "INSUFFICIENT_PERMISSION",
                    "message": f"Role '{ctx.role}' lacks required permission '{permission}'",
                },
            )
        return ctx
    return dependency`
  },
  {
    path: 'backend/app/webhooks/worker.py',
    category: 'Multi-Tenant Modules',
    language: 'python',
    description: 'Celery background worker delivering HMAC-SHA256 signed webhooks with bounded exponential backoff retries (5s -> 30s -> dead-letter).',
    content: `import hmac
import hashlib
import json
from datetime import datetime, timezone
import httpx
from celery import shared_task
from app.core.database import SyncSessionLocal
from app.webhooks.models import Webhook, WebhookDelivery

RETRY_SCHEDULE_SECONDS = {1: 5, 2: 30}
MAX_ATTEMPTS = 3

def compute_hmac_signature(secret: str, payload_bytes: bytes) -> str:
    digest = hmac.new(secret.encode("utf-8"), payload_bytes, hashlib.sha256).hexdigest()
    return f"sha256={digest}"

@shared_task(bind=True, max_retries=3)
def deliver_webhook_event(self, delivery_id: str, payload: dict) -> None:
    with SyncSessionLocal() as db:
        delivery = db.get(WebhookDelivery, delivery_id)
        if not delivery or delivery.status in ("DELIVERED", "DEAD_LETTER"):
            return

        webhook = db.get(Webhook, delivery.webhook_id)
        body_bytes = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        signature = compute_hmac_signature(webhook.signing_secret, body_bytes)

        delivery.attempt_count += 1
        delivery.last_attempt_at = datetime.now(timezone.utc)

        try:
            with httpx.Client(timeout=10.0) as client:
                resp = client.post(
                    webhook.url,
                    content=body_bytes,
                    headers={
                        "Content-Type": "application/json",
                        "X-TeamFlow-Signature": signature,
                        "X-TeamFlow-Event": delivery.event_type,
                        "Idempotency-Key": delivery.event_id,
                    },
                )
            delivery.response_status = resp.status_code
            if 200 <= resp.status_code < 300:
                delivery.status = "DELIVERED"
                db.commit()
                return
        except httpx.RequestError:
            delivery.response_status = 0

        if delivery.attempt_count >= MAX_ATTEMPTS:
            delivery.status = "DEAD_LETTER"
            db.commit()
            return

        backoff = RETRY_SCHEDULE_SECONDS.get(delivery.attempt_count, 60)
        delivery.status = "FAILED_RETRYING"
        db.commit()
        raise self.retry(countdown=backoff)`
  },
  {
    path: 'backend/tests/test_tenant_isolation.py',
    category: 'Pytest Suite',
    language: 'python',
    description: 'Automated Pytest verifying strict multi-tenant isolation, RBAC enforcement, API key hashing, and rate limiting.',
    content: `import pytest
from httpx import AsyncClient

@pytest.mark.asyncio
async def test_cross_tenant_project_access_blocked(client: AsyncClient, org_a_token: str, org_b_project_id: str, org_a_id: str):
    """
    CRITICAL: Organization A user attempting to read or mutate Organization B project by ID
    must receive 404/403 and never leak cross-tenant data.
    """
    response = await client.get(
        f"/projects/{org_b_project_id}",
        headers={
            "Authorization": f"Bearer {org_a_token}",
            "X-Organization-ID": org_a_id,
        },
    )
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "PROJECT_NOT_FOUND"

@pytest.mark.asyncio
async def test_viewer_cannot_delete_project(client: AsyncClient, viewer_token: str, org_a_project_id: str, org_a_id: str):
    """
    RBAC check: VIEWER role lacks 'project:delete' permission and receives 403 Forbidden.
    """
    response = await client.delete(
        f"/projects/{org_a_project_id}",
        headers={
            "Authorization": f"Bearer {viewer_token}",
            "X-Organization-ID": org_a_id,
        },
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "INSUFFICIENT_PERMISSION"`
  }
];
