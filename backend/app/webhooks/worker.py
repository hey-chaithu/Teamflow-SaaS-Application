import hashlib
import hmac
import json
from datetime import datetime, timedelta, timezone
import httpx
try:
    from celery import shared_task
except ImportError:
    def shared_task(*args, **kwargs):
        def decorator(func):
            return func
        return decorator

from app.core.database import SyncSessionLocal
from app.core.logging import logger
from app.webhooks.models import Webhook, WebhookDelivery

RETRY_SCHEDULE_SECONDS = {1: 5, 2: 30}
MAX_ATTEMPTS = 3


def compute_hmac_signature(secret: str, payload_bytes: bytes) -> str:
    digest = hmac.new(secret.encode("utf-8"), payload_bytes, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


@shared_task(bind=True, max_retries=3)
def deliver_webhook_event(self, delivery_id: str, payload: dict) -> None:
    """
    Celery background job for reliable outgoing webhook delivery.
    Signs payload with HMAC-SHA256 (X-TeamFlow-Signature) and implements
    bounded retries (Attempt 1 -> 5s -> Attempt 2 -> 30s -> Attempt 3).
    """
    with SyncSessionLocal() as db:
        delivery = db.get(WebhookDelivery, delivery_id)
        if not delivery or delivery.status in ("DELIVERED", "DEAD_LETTER"):
            return

        webhook = db.get(Webhook, delivery.webhook_id)
        if not webhook or not webhook.is_active:
            return

        body_bytes = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        signature = compute_hmac_signature(webhook.signing_secret, body_bytes)

        delivery.attempt_count += 1
        now = datetime.now(timezone.utc)
        delivery.last_attempt_at = now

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
                delivery.next_retry_at = None
                db.commit()
                logger.info(
                    "webhook_delivered",
                    delivery_id=delivery_id,
                    event_id=delivery.event_id,
                    attempt=delivery.attempt_count,
                )
                return
        except httpx.RequestError as exc:
            delivery.response_status = 0
            logger.warning("webhook_delivery_network_error", delivery_id=delivery_id, error=str(exc))

        if delivery.attempt_count >= MAX_ATTEMPTS:
            delivery.status = "DEAD_LETTER"
            delivery.next_retry_at = None
            db.commit()
            logger.error("webhook_max_retries_exceeded", delivery_id=delivery_id)
            return

        backoff = RETRY_SCHEDULE_SECONDS.get(delivery.attempt_count, 60)
        delivery.status = "FAILED_RETRYING"
        delivery.next_retry_at = now + timedelta(seconds=backoff)
        db.commit()
        if self is not None and hasattr(self, "retry"):
            raise self.retry(countdown=backoff)

