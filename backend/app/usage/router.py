from datetime import datetime, timedelta, timezone
from uuid import UUID
from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from app.auth.dependencies import TenantContext, require_permission
from app.core.database import get_db
from app.usage.models import UsageRecord

router = APIRouter(prefix="/usage", tags=["Usage Tracking"])


class UsageRecordResponse(BaseModel):
    id: UUID
    organization_id: UUID
    api_key_id: UUID | None
    endpoint: str
    method: str
    status_code: int
    response_time: float
    timestamp: datetime

    model_config = {"from_attributes": True}


class UsageSummaryResponse(BaseModel):
    requests_today: int
    requests_this_month: int
    successful_requests: int
    failed_requests: int
    average_response_time_ms: float


@router.get(
    "",
    response_model=list[UsageRecordResponse],
    summary="List paginated API usage records for the organization",
)
async def list_usage(
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
    ctx: TenantContext = Depends(require_permission("usage:read")),
    db: AsyncSession = Depends(get_db),
) -> list[UsageRecord]:
    offset = (page - 1) * limit
    stmt = (
        select(UsageRecord)
        .where(UsageRecord.organization_id == ctx.organization_id)
        .order_by(UsageRecord.timestamp.desc())
        .offset(offset)
        .limit(limit)
    )
    return list((await db.execute(stmt)).scalars().all())


@router.get(
    "/summary",
    response_model=UsageSummaryResponse,
    summary="Get aggregated API usage metrics for the organization",
)
async def get_usage_summary(
    ctx: TenantContext = Depends(require_permission("usage:read")),
    db: AsyncSession = Depends(get_db),
) -> UsageSummaryResponse:
    now = datetime.now(timezone.utc)
    start_of_day = now - timedelta(days=1)
    start_of_month = now - timedelta(days=30)

    today_count = (
        await db.execute(
            select(func.count(UsageRecord.id)).where(
                UsageRecord.organization_id == ctx.organization_id,
                UsageRecord.timestamp >= start_of_day,
            )
        )
    ).scalar_one()

    month_count = (
        await db.execute(
            select(func.count(UsageRecord.id)).where(
                UsageRecord.organization_id == ctx.organization_id,
                UsageRecord.timestamp >= start_of_month,
            )
        )
    ).scalar_one()

    success_count = (
        await db.execute(
            select(func.count(UsageRecord.id)).where(
                UsageRecord.organization_id == ctx.organization_id,
                UsageRecord.status_code < 400,
            )
        )
    ).scalar_one()

    failed_count = (
        await db.execute(
            select(func.count(UsageRecord.id)).where(
                UsageRecord.organization_id == ctx.organization_id,
                UsageRecord.status_code >= 400,
            )
        )
    ).scalar_one()

    avg_latency = (
        await db.execute(
            select(func.avg(UsageRecord.response_time)).where(
                UsageRecord.organization_id == ctx.organization_id
            )
        )
    ).scalar_one()

    return UsageSummaryResponse(
        requests_today=int(today_count or 0),
        requests_this_month=int(month_count or 0),
        successful_requests=int(success_count or 0),
        failed_requests=int(failed_count or 0),
        average_response_time_ms=round(float(avg_latency or 0.0), 2),
    )
