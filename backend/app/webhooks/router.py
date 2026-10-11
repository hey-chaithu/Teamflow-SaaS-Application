import secrets
from datetime import datetime
from uuid import UUID
from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, status
from pydantic import BaseModel, Field, HttpUrl
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.auth.dependencies import TenantContext, require_permission
from app.core.config import settings
from app.core.database import get_db
from app.webhooks.models import Webhook, WebhookDelivery
from app.webhooks.worker import deliver_webhook_event

router = APIRouter(prefix="/webhooks", tags=["Webhooks"])


class WebhookCreate(BaseModel):
    url: HttpUrl
    events: list[str] = Field(..., min_length=1, max_length=10)


class WebhookResponse(BaseModel):
    id: UUID
    organization_id: UUID
    url: str
    events: list[str]
    is_active: bool
    created_at: datetime

    model_config = {"from_attributes": True}


class WebhookCreatedSecretResponse(WebhookResponse):
    signing_secret: str


class WebhookEventTriggerRequest(BaseModel):
    type: str = Field(..., min_length=3, max_length=64)
    data: dict = Field(default_factory=dict)


@router.post(
    "",
    response_model=WebhookCreatedSecretResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Register an outgoing webhook endpoint and generate an HMAC signing secret",
)
async def create_webhook(
    payload: WebhookCreate,
    ctx: TenantContext = Depends(require_permission("organization:update")),
    db: AsyncSession = Depends(get_db),
) -> Webhook:
    signing_secret = f"whsec_{secrets.token_hex(24)}"
    hook = Webhook(
        organization_id=ctx.organization_id,
        url=str(payload.url),
        signing_secret=signing_secret,
        events=payload.events,
        is_active=True,
    )
    db.add(hook)
    await db.flush()
    return hook


@router.get(
    "",
    response_model=list[WebhookResponse],
    summary="List registered webhooks for the organization",
)
async def list_webhooks(
    ctx: TenantContext = Depends(require_permission("organization:read")),
    db: AsyncSession = Depends(get_db),
) -> list[Webhook]:
    stmt = select(Webhook).where(Webhook.organization_id == ctx.organization_id)
    return list((await db.execute(stmt)).scalars().all())


@router.delete(
    "/{webhook_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a webhook subscription",
)
async def delete_webhook(
    webhook_id: UUID,
    ctx: TenantContext = Depends(require_permission("organization:update")),
    db: AsyncSession = Depends(get_db),
) -> None:
    stmt = select(Webhook).where(
        Webhook.id == webhook_id,
        Webhook.organization_id == ctx.organization_id,
    )
    hook = (await db.execute(stmt)).scalar_one_or_none()
    if not hook:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "WEBHOOK_NOT_FOUND", "message": "Webhook not found"},
        )
    await db.delete(hook)
    await db.flush()


@router.post(
    "/events",
    status_code=status.HTTP_202_ACCEPTED,
    summary="Trigger an outgoing webhook event with Idempotency-Key deduplication",
)
async def emit_webhook_event(
    payload: WebhookEventTriggerRequest,
    background_tasks: BackgroundTasks,
    idempotency_key: str = Header(..., alias="Idempotency-Key", min_length=4, max_length=128),
    ctx: TenantContext = Depends(require_permission("project:create")),
    db: AsyncSession = Depends(get_db),
) -> dict:
    stmt = select(Webhook).where(
        Webhook.organization_id == ctx.organization_id,
        Webhook.is_active.is_(True),
    )
    hooks = list((await db.execute(stmt)).scalars().all())
    queued_deliveries: list[str] = []

    for hook in hooks:
        if payload.type not in hook.events:
            continue

        existing = (
            await db.execute(
                select(WebhookDelivery).where(
                    WebhookDelivery.webhook_id == hook.id,
                    WebhookDelivery.event_id == idempotency_key,
                )
            )
        ).scalar_one_or_none()
        if existing:
            continue

        delivery = WebhookDelivery(
            organization_id=ctx.organization_id,
            webhook_id=hook.id,
            event_id=idempotency_key,
            event_type=payload.type,
            attempt_count=0,
            status="PENDING",
        )
        db.add(delivery)
        await db.flush()
        queued_deliveries.append(str(delivery.id))

        event_envelope = {
            "id": idempotency_key,
            "type": payload.type,
            "created_at": datetime.utcnow().isoformat() + "Z",
            "data": payload.data,
        }
        dispatched = False
        if settings.CELERY_BROKER_URL:
            try:
                deliver_webhook_event.delay(str(delivery.id), event_envelope)
                dispatched = True
            except Exception:
                dispatched = False

        if not dispatched:
            background_tasks.add_task(deliver_webhook_event, None, str(delivery.id), event_envelope)

    return {
        "event_id": idempotency_key,
        "queued_deliveries": queued_deliveries,
    }

