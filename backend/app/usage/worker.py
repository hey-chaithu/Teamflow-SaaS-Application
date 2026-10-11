from uuid import UUID
try:
    from celery import shared_task
except ImportError:
    def shared_task(func=None, **kwargs):
        if func is None:
            return lambda f: f
        return func

from app.core.database import SyncSessionLocal
from app.usage.models import UsageRecord


@shared_task
def record_api_usage_job(
    organization_id: str,
    api_key_id: str | None,
    endpoint: str,
    method: str,
    status_code: int,
    response_time: float,
) -> None:
    with SyncSessionLocal() as db:
        entry = UsageRecord(
            organization_id=UUID(organization_id),
            api_key_id=UUID(api_key_id) if api_key_id else None,
            endpoint=endpoint,
            method=method,
            status_code=status_code,
            response_time=response_time,
        )
        db.add(entry)
        db.commit()
