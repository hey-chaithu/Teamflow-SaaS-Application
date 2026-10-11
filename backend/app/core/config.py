from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    APP_ENV: str = "production"
    APP_NAME: str = "TeamFlow"

    DATABASE_URL: str = "postgresql+asyncpg://teamflow:change-me@postgres:5432/teamflow"
    DATABASE_SYNC_URL: str | None = None
    DATABASE_POOL_SIZE: int = 10
    DATABASE_MAX_OVERFLOW: int = 5
    DATABASE_POOL_TIMEOUT: int = 30
    DATABASE_POOL_RECYCLE: int = 300

    # Optional Redis Cloud configuration for rate limiting
    REDIS_URL: str | None = None

    # Optional Celery worker configuration (not required for single-service deployments)
    CELERY_BROKER_URL: str | None = None
    CELERY_RESULT_BACKEND: str | None = None

    JWT_SECRET: str = "change-this-256-bit-jwt-secret-in-production"
    JWT_ALGORITHM: str = "HS256"
    JWT_ACCESS_EXPIRE_MINUTES: int = 15
    JWT_REFRESH_EXPIRE_DAYS: int = 7
    API_KEY_SECRET: str = "change-this-api-key-pepper-in-production"

    CORS_ORIGINS: str = "http://localhost:5173,http://localhost:3000"
    RATE_LIMIT_USER_PER_MINUTE: int = 100
    RATE_LIMIT_API_KEY_PER_MINUTE: int = 60

    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.CORS_ORIGINS.split(",") if origin.strip()]

    @property
    def async_database_url(self) -> str:
        url = self.DATABASE_URL
        if url.startswith("postgres://"):
            url = url.replace("postgres://", "postgresql+asyncpg://", 1)
        elif url.startswith("postgresql://") and not url.startswith("postgresql+"):
            url = url.replace("postgresql://", "postgresql+asyncpg://", 1)

        # Convert Aiven / standard PostgreSQL sslmode to ssl for asyncpg compatibility
        if "+asyncpg" in url and "sslmode=require" in url:
            url = url.replace("sslmode=require", "ssl=require")
        return url

    @property
    def sync_database_url(self) -> str:
        url = self.DATABASE_SYNC_URL or self.DATABASE_URL
        if url.startswith("postgres://"):
            url = url.replace("postgres://", "postgresql+psycopg2://", 1)
        elif url.startswith("postgresql://") and not url.startswith("postgresql+"):
            url = url.replace("postgresql://", "postgresql+psycopg2://", 1)
        elif "+asyncpg" in url:
            url = url.replace("+asyncpg", "+psycopg2")

        # Convert ssl parameter for psycopg2 (Alembic sync engine)
        if "+psycopg2" in url and "ssl=require" in url and "sslmode=require" not in url:
            url = url.replace("ssl=require", "sslmode=require")
        return url


settings = Settings()

