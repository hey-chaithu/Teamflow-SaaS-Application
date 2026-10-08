from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.auth.dependencies import TenantContext, require_permission
from app.core.database import get_db
from app.members.schemas import MemberInviteRequest, MemberResponse
from app.organizations.models import OrganizationMember

router = APIRouter(prefix="/members", tags=["Team Members & RBAC"])


@router.get(
    "",
    response_model=list[MemberResponse],
    summary="List members of the active organization",
)
async def list_members(
    ctx: TenantContext = Depends(require_permission("organization:read")),
    db: AsyncSession = Depends(get_db),
) -> list[OrganizationMember]:
    stmt = select(OrganizationMember).where(
        OrganizationMember.organization_id == ctx.organization_id
    )
    return list((await db.execute(stmt)).scalars().all())


@router.post(
    "",
    response_model=MemberResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Invite a user to the organization with a specific RBAC role",
)
async def invite_member(
    payload: MemberInviteRequest,
    ctx: TenantContext = Depends(require_permission("member:invite")),
    db: AsyncSession = Depends(get_db),
) -> OrganizationMember:
    member = OrganizationMember(
        organization_id=ctx.organization_id,
        user_id=payload.user_id,
        role=payload.role,
    )
    db.add(member)
    await db.flush()
    return member


@router.delete(
    "/{member_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Remove a member from the organization",
)
async def remove_member(
    member_id: UUID,
    ctx: TenantContext = Depends(require_permission("member:remove")),
    db: AsyncSession = Depends(get_db),
) -> None:
    stmt = select(OrganizationMember).where(
        OrganizationMember.id == member_id,
        OrganizationMember.organization_id == ctx.organization_id,
    )
    member = (await db.execute(stmt)).scalar_one_or_none()
    if not member:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "MEMBER_NOT_FOUND", "message": "Member not found in organization"},
        )
    await db.delete(member)
    await db.flush()
