from fastapi import APIRouter, Depends, status
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.database import get_db
from app.core.redis import redis_client

router = APIRouter(prefix="/health", tags=["Health Checks"])


@router.get(
    "/live",
    summary="Liveness probe — returns whether the FastAPI process is alive",
)
async def liveness_check() -> dict:
    return {"status": "ok"}


@router.get(
    "/ready",
    summary="Readiness probe — verifies PostgreSQL and Redis connectivity",
)
async def readiness_check(db: AsyncSession = Depends(get_db)) -> JSONResponse:
    db_status = "ok"

    try:
        await db.execute(text("SELECT 1"))
    except Exception:
        db_status = "error"

    if redis_client is not None:
        try:
            await redis_client.ping()
            redis_status = "ok"
        except Exception:
            redis_status = "unreachable"
    else:
        redis_status = "disabled"

    overall = "ok" if db_status == "ok" else "error"
    http_code = (
        status.HTTP_200_OK
        if db_status == "ok"
        else status.HTTP_503_SERVICE_UNAVAILABLE
    )
    return JSONResponse(
        status_code=http_code,
        content={
            "status": overall,
            "database": db_status,
            "redis": redis_status,
        },
    )

