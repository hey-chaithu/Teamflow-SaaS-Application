from logging.config import fileConfig
from alembic import context
from sqlalchemy import engine_from_config, pool
from app.core.config import settings
from app.core.database import Base

# Import all models so Alembic autogenerate detects metadata
from app.auth.models import RefreshToken, User  # noqa: F401
from app.organizations.models import Organization, OrganizationMember  # noqa: F401
from app.projects.models import Project  # noqa: F401
from app.tasks.models import Task  # noqa: F401
from app.api_keys.models import ApiKey  # noqa: F401
from app.webhooks.models import Webhook, WebhookDelivery  # noqa: F401
from app.usage.models import UsageRecord  # noqa: F401
from app.audit.models import AuditLog  # noqa: F401

config = context.config
config.set_main_option("sqlalchemy.url", settings.sync_database_url)

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
