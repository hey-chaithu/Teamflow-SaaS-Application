from datetime import datetime
from typing import Literal
from uuid import UUID
from pydantic import BaseModel


class MemberInviteRequest(BaseModel):
    user_id: UUID
    role: Literal["OWNER", "ADMIN", "MEMBER", "VIEWER"] = "MEMBER"


class MemberResponse(BaseModel):
    id: UUID
    organization_id: UUID
    user_id: UUID
    role: str
    created_at: datetime

    model_config = {"from_attributes": True}
