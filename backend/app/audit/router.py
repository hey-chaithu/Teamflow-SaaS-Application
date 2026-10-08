from datetime import datetime
from uuid import UUID
from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.audit.models import AuditLog
from app.auth.dependencies import TenantContext, require_permission
from app.core.database import get_db

router = APIRouter(prefix="/audit-logs", tags=["Audit Logs"])


class AuditLogResponse(BaseModel):
    id: UUID
    organization_id: UUID
    user_id: UUID
    action: str
    resource_type: str
    resource_id: str
    ip_address: str
    user_agent: str
    created_at: datetime

    model_config = {"from_attributes": True}


@router.get(
    "",
    response_model=list[AuditLogResponse],
    summary="List security audit logs for the organization (restricted to audit:read)",
)
async def list_audit_logs(
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
    ctx: TenantContext = Depends(require_permission("audit:read")),
    db: AsyncSession = Depends(get_db),
) -> list[AuditLog]:
    offset = (page - 1) * limit
    stmt = (
        select(AuditLog)
        .where(AuditLog.organization_id == ctx.organization_id)
        .order_by(AuditLog.created_at.desc())
        .offset(offset)
        .limit(limit)
    )
    return list((await db.execute(stmt)).scalars().all())
