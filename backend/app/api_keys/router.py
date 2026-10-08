from datetime import datetime, timezone
from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.api_keys.models import ApiKey
from app.api_keys.schemas import ApiKeyCreate, ApiKeyCreatedSecretResponse, ApiKeyResponse
from app.auth.dependencies import TenantContext, require_permission
from app.core.config import settings
from app.core.database import get_db
from app.core.redis import check_rate_limit
from app.core.security import generate_api_key, hash_api_key
from app.projects.models import Project
from app.projects.schemas import ProjectResponse

router = APIRouter(tags=["API Keys & Public API"])
api_key_scheme = HTTPBearer(auto_error=False)


@router.post(
    "/api-keys",
    response_model=ApiKeyCreatedSecretResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Generate a new organization API key (raw key returned once, SHA-256 hash stored)",
)
async def create_org_api_key(
    payload: ApiKeyCreate,
    ctx: TenantContext = Depends(require_permission("api_key:create")),
    db: AsyncSession = Depends(get_db),
) -> dict:
    raw_key, key_prefix, key_hash = generate_api_key()
    record = ApiKey(
        organization_id=ctx.organization_id,
        name=payload.name,
        key_prefix=key_prefix,
        key_hash=key_hash,
        created_by=ctx.user_id,
        expires_at=payload.expires_at,
    )
    db.add(record)
    await db.flush()
    return {
        **ApiKeyResponse.model_validate(record).model_dump(),
        "raw_key": raw_key,
    }


@router.get(
    "/api-keys",
    response_model=list[ApiKeyResponse],
    summary="List organization API keys (never exposes raw key or key_hash)",
)
async def list_org_api_keys(
    ctx: TenantContext = Depends(require_permission("api_key:read")),
    db: AsyncSession = Depends(get_db),
) -> list[ApiKey]:
    stmt = (
        select(ApiKey)
        .where(ApiKey.organization_id == ctx.organization_id)
        .order_by(ApiKey.created_at.desc())
    )
    return list((await db.execute(stmt)).scalars().all())


@router.post(
    "/api-keys/{key_id}/rotate",
    response_model=ApiKeyCreatedSecretResponse,
    summary="Rotate an active API key and return the new raw secret once",
)
async def rotate_org_api_key(
    key_id: UUID,
    ctx: TenantContext = Depends(require_permission("api_key:create")),
    db: AsyncSession = Depends(get_db),
) -> dict:
    stmt = (
        select(ApiKey)
        .where(ApiKey.id == key_id, ApiKey.organization_id == ctx.organization_id)
        .with_for_update()
    )
    record = (await db.execute(stmt)).scalar_one_or_none()
    if not record or record.revoked_at is not None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "API_KEY_NOT_FOUND", "message": "Active API key not found"},
        )
    raw_key, key_prefix, key_hash = generate_api_key()
    record.key_prefix = key_prefix
    record.key_hash = key_hash
    await db.flush()
    return {
        **ApiKeyResponse.model_validate(record).model_dump(),
        "raw_key": raw_key,
    }


@router.delete(
    "/api-keys/{key_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke an API key (uses row-level locking to prevent race conditions)",
)
async def revoke_org_api_key(
    key_id: UUID,
    ctx: TenantContext = Depends(require_permission("api_key:revoke")),
    db: AsyncSession = Depends(get_db),
) -> None:
    stmt = (
        select(ApiKey)
        .where(ApiKey.id == key_id, ApiKey.organization_id == ctx.organization_id)
        .with_for_update()
    )
    record = (await db.execute(stmt)).scalar_one_or_none()
    if not record:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "API_KEY_NOT_FOUND", "message": "API key not found"},
        )
    if record.revoked_at is None:
        record.revoked_at = datetime.now(timezone.utc)
        await db.flush()


@router.get(
    "/public-api/projects",
    response_model=list[ProjectResponse],
    summary="Public API endpoint authenticated via Bearer tf_live_xxxxx API key",
)
async def public_api_list_projects(
    request: Request,
    response: Response,
    credentials: HTTPAuthorizationCredentials | None = Depends(api_key_scheme),
    db: AsyncSession = Depends(get_db),
) -> list[Project]:
    if not credentials or not credentials.credentials.startswith("tf_live_"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "INVALID_API_KEY", "message": "Valid tf_live_ API key required"},
        )

    computed_hash = hash_api_key(credentials.credentials)
    stmt = select(ApiKey).where(ApiKey.key_hash == computed_hash)
    api_key = (await db.execute(stmt)).scalar_one_or_none()

    now = datetime.now(timezone.utc)
    if (
        not api_key
        or api_key.revoked_at is not None
        or (api_key.expires_at is not None and api_key.expires_at < now)
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "API_KEY_UNAUTHORIZED", "message": "API key is invalid, expired, or revoked"},
        )

    await check_rate_limit(
        request,
        response,
        identifier=f"apikey:{api_key.id}",
        limit_per_minute=settings.RATE_LIMIT_API_KEY_PER_MINUTE,
    )

    api_key.last_used_at = now
    await db.flush()

    proj_stmt = (
        select(Project)
        .where(Project.organization_id == api_key.organization_id)
        .order_by(Project.created_at.desc())
        .limit(50)
    )
    return list((await db.execute(proj_stmt)).scalars().all())
