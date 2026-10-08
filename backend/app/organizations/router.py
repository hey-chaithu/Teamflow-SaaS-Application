from uuid import UUID
from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession
from app.auth.dependencies import TenantContext, get_current_user, require_permission
from app.auth.models import User
from app.core.database import get_db
from app.organizations.models import Organization
from app.organizations.schemas import (
    OrganizationCreate,
    OrganizationResponse,
    OrganizationUpdate,
)
from app.organizations.service import (
    create_organization_atomic,
    delete_organization_scoped,
    get_organization_scoped,
    list_user_organizations,
    update_organization_scoped,
)

router = APIRouter(prefix="/organizations", tags=["Organizations"])


@router.post(
    "",
    response_model=OrganizationResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new organization and assign OWNER membership",
)
async def create_organization(
    payload: OrganizationCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Organization:
    return await create_organization_atomic(db, current_user.id, payload)


@router.get(
    "",
    response_model=list[OrganizationResponse],
    summary="List all organizations the current user belongs to",
)
async def list_organizations(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[Organization]:
    return await list_user_organizations(db, current_user.id)


@router.get(
    "/{organization_id}",
    response_model=OrganizationResponse,
    summary="Get organization details (requires membership)",
)
async def get_organization(
    organization_id: UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Organization:
    return await get_organization_scoped(db, organization_id, current_user.id)


@router.patch(
    "/{organization_id}",
    response_model=OrganizationResponse,
    summary="Update organization name (requires organization:update)",
)
async def update_organization(
    organization_id: UUID,
    payload: OrganizationUpdate,
    ctx: TenantContext = Depends(require_permission("organization:update")),
    db: AsyncSession = Depends(get_db),
) -> Organization:
    return await update_organization_scoped(db, ctx.organization_id, payload)


@router.delete(
    "/{organization_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete organization (requires OWNER role)",
)
async def delete_organization(
    organization_id: UUID,
    ctx: TenantContext = Depends(require_permission("organization:update")),
    db: AsyncSession = Depends(get_db),
) -> None:
    await delete_organization_scoped(db, ctx.organization_id)
