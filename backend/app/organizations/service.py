from uuid import UUID
from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.organizations.models import Organization, OrganizationMember
from app.organizations.schemas import OrganizationCreate, OrganizationUpdate


async def create_organization_atomic(
    db: AsyncSession, user_id: UUID, payload: OrganizationCreate
) -> Organization:
    """
    Transactional organization creation:
    Creates organization AND assigns creator as OWNER in the same DB transaction.
    """
    org = Organization(
        name=payload.name,
        slug=payload.slug,
        created_by=user_id,
    )
    db.add(org)
    await db.flush()

    membership = OrganizationMember(
        organization_id=org.id,
        user_id=user_id,
        role="OWNER",
    )
    db.add(membership)
    await db.flush()
    return org


async def list_user_organizations(db: AsyncSession, user_id: UUID) -> list[Organization]:
    stmt = (
        select(Organization)
        .join(OrganizationMember, OrganizationMember.organization_id == Organization.id)
        .where(OrganizationMember.user_id == user_id)
        .order_by(Organization.created_at.desc())
    )
    return list((await db.execute(stmt)).scalars().all())


async def get_organization_scoped(
    db: AsyncSession, organization_id: UUID, user_id: UUID
) -> Organization:
    stmt = (
        select(Organization)
        .join(OrganizationMember, OrganizationMember.organization_id == Organization.id)
        .where(
            Organization.id == organization_id,
            OrganizationMember.user_id == user_id,
        )
    )
    org = (await db.execute(stmt)).scalar_one_or_none()
    if not org:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "ORGANIZATION_NOT_FOUND", "message": "Organization not found"},
        )
    return org


async def update_organization_scoped(
    db: AsyncSession, organization_id: UUID, payload: OrganizationUpdate
) -> Organization:
    org = await db.get(Organization, organization_id)
    if not org:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "ORGANIZATION_NOT_FOUND", "message": "Organization not found"},
        )
    org.name = payload.name
    await db.flush()
    return org


async def delete_organization_scoped(db: AsyncSession, organization_id: UUID) -> None:
    org = await db.get(Organization, organization_id)
    if not org:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "ORGANIZATION_NOT_FOUND", "message": "Organization not found"},
        )
    await db.delete(org)
    await db.flush()
