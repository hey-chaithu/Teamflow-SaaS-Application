from typing import Callable
from uuid import UUID
from fastapi import Depends, Header, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.auth.models import User
from app.core.config import settings
from app.core.database import get_db
from app.core.redis import check_rate_limit
from app.core.security import decode_access_token
from app.organizations.models import ROLE_PERMISSIONS, OrganizationMember


class TenantContext:
    def __init__(self, user_id: UUID, email: str, organization_id: UUID, role: str):
        self.user_id = user_id
        self.email = email
        self.organization_id = organization_id
        self.role = role


async def get_current_user(
    request: Request,
    response: Response,
    token_payload: dict = Depends(decode_access_token),
    db: AsyncSession = Depends(get_db),
) -> User:
    user_id = UUID(token_payload["sub"])
    await check_rate_limit(
        request,
        response,
        identifier=f"user:{user_id}",
        limit_per_minute=settings.RATE_LIMIT_USER_PER_MINUTE,
    )
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "USER_NOT_FOUND", "message": "Authenticated user not found"},
        )
    return user


async def get_current_tenant_context(
    x_organization_id: UUID = Header(..., alias="X-Organization-ID"),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> TenantContext:
    stmt = select(OrganizationMember).where(
        OrganizationMember.organization_id == x_organization_id,
        OrganizationMember.user_id == user.id,
    )
    membership = (await db.execute(stmt)).scalar_one_or_none()
    if not membership:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "TENANT_ACCESS_DENIED",
                "message": "User is not a member of the specified organization",
            },
        )
    return TenantContext(
        user_id=user.id,
        email=user.email,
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

    return dependency
