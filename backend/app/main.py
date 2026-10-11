from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.api_keys.router import router as api_keys_router
from app.audit.router import router as audit_router
from app.auth.router import router as auth_router
from app.core.config import settings
from app.core.database import engine
from app.core.exceptions import register_exception_handlers
from app.core.logging import StructuredLoggingMiddleware, logger
from app.core.redis import redis_client
from app.health.router import router as health_router
from app.members.router import router as members_router
from app.organizations.router import router as organizations_router
from app.projects.router import router as projects_router
from app.tasks.router import router as tasks_router
from app.usage.router import router as usage_router
from app.webhooks.router import router as webhooks_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("teamflow_api_starting", env=settings.APP_ENV)
    yield
    logger.info("teamflow_api_shutting_down_gracefully")
    if redis_client is not None:
        try:
            await redis_client.aclose()
        except Exception:
            pass
    await engine.dispose()


app = FastAPI(
    title="TeamFlow B2B SaaS API",
    version="1.0.0",
    description=(
        "Multi-Tenant B2B SaaS Modular Monolith featuring RBAC, Argon2id + JWT Auth, "
        "SHA-256 API Keys, Redis Distributed Rate Limiting, HMAC-SHA256 Webhooks via Celery, "
        "Usage Telemetry, and Immutable Audit Logging."
    ),
    lifespan=lifespan,
)

app.add_middleware(StructuredLoggingMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Organization-ID", "Idempotency-Key", "X-Request-ID"],
)

register_exception_handlers(app)

app.include_router(health_router)
app.include_router(auth_router)
app.include_router(organizations_router)
app.include_router(members_router)
app.include_router(projects_router)
app.include_router(tasks_router)
app.include_router(api_keys_router)
app.include_router(usage_router)
app.include_router(webhooks_router)
app.include_router(audit_router)
