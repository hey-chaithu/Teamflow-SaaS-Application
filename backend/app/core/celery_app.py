try:
    from celery import Celery
except ImportError:
    Celery = None

from app.core.config import settings

if Celery and settings.CELERY_BROKER_URL:
    celery_app = Celery(
        "teamflow_worker",
        broker=settings.CELERY_BROKER_URL,
        backend=settings.CELERY_RESULT_BACKEND or settings.CELERY_BROKER_URL,
        include=[
            "app.webhooks.worker",
            "app.usage.worker",
        ],
    )
    celery_app.conf.update(
        task_serializer="json",
        accept_content=["json"],
        result_serializer="json",
        timezone="UTC",
        enable_utc=True,
        task_acks_late=True,
        worker_prefetch_multiplier=1,
    )
else:
    celery_app = None

