import time
import redis.asyncio as redis
from fastapi import HTTPException, Request, Response, status
from app.core.config import settings
from app.core.logging import logger

redis_client = redis.from_url(settings.REDIS_URL, decode_responses=True)


async def check_rate_limit(
    request: Request,
    response: Response,
    identifier: str,
    limit_per_minute: int,
) -> None:
    """
    Distributed Redis fixed-window rate limiter shared across all FastAPI instances.
    Gracefully degrades if Redis is temporarily unavailable.
    """
    window = int(time.time() // 60)
    key = f"rl:{identifier}:{window}"
    try:
        pipe = redis_client.pipeline()
        pipe.incr(key)
        pipe.expire(key, 65)
        count, _ = await pipe.execute()

        remaining = max(0, limit_per_minute - int(count))
        response.headers["X-RateLimit-Limit"] = str(limit_per_minute)
        response.headers["X-RateLimit-Remaining"] = str(remaining)
        response.headers["X-RateLimit-Reset"] = str((window + 1) * 60)

        if int(count) > limit_per_minute:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail={
                    "code": "RATE_LIMIT_EXCEEDED",
                    "message": f"Rate limit of {limit_per_minute} requests/minute exceeded.",
                },
            )
    except redis.RedisError as exc:
        logger.warning("redis_rate_limiter_unavailable", error=str(exc))
