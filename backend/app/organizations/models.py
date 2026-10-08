import uuid
from datetime import datetime, timezone
from sqlalchemy import DateTime, ForeignKey, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column
from app.core.database import Base

ROLE_PERMISSIONS: dict[str, set[str]] = {
    "OWNER": {
        "organization:read",
        "organization:update",
        "member:invite",
        "member:remove",
        "project:create",
        "project:read",
        "project:update",
        "project:delete",
        "task:create",
        "task:read",
        "task:update",
        "task:delete",
        "api_key:create",
        "api_key:read",
        "api_key:revoke",
        "audit:read",
        "usage:read",
    },
    "ADMIN": {
        "organization:read",
        "organization:update",
        "member:invite",
        "member:remove",
        "project:create",
        "project:read",
        "project:update",
        "project:delete",
        "task:create",
        "task:read",
        "task:update",
        "task:delete",
        "api_key:create",
        "api_key:read",
        "api_key:revoke",
        "audit:read",
        "usage:read",
    },
    "MEMBER": {
        "organization:read",
        "project:create",
        "project:read",
        "project:update",
        "task:create",
        "task:read",
        "task:update",
        "api_key:read",
        "usage:read",
    },
    "VIEWER": {
        "organization:read",
        "project:read",
        "task:read",
    },
}


class Organization(Base):
    __tablename__ = "organizations"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    slug: Mapped[str] = mapped_column(String(100), unique=True, index=True, nullable=False)
    created_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class OrganizationMember(Base):
    __tablename__ = "organization_members"
    __table_args__ = (
        UniqueConstraint("organization_id", "user_id", name="uq_org_member_user"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    organization_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("organizations.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    role: Mapped[str] = mapped_column(String(20), nullable=False, default="MEMBER")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False
    )
