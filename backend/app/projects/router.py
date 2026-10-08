from uuid import UUID
from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession
from app.auth.dependencies import TenantContext, require_permission
from app.core.database import get_db
from app.projects.models import Project
from app.projects.schemas import ProjectCreate, ProjectResponse, ProjectUpdate
from app.projects.service import (
    create_project_scoped,
    delete_project_scoped,
    get_project_scoped,
    list_projects_scoped,
    update_project_scoped,
)

router = APIRouter(prefix="/projects", tags=["Projects"])


@router.post(
    "",
    response_model=ProjectResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create an organization-scoped project",
)
async def create_project(
    payload: ProjectCreate,
    ctx: TenantContext = Depends(require_permission("project:create")),
    db: AsyncSession = Depends(get_db),
) -> Project:
    return await create_project_scoped(db, ctx.organization_id, ctx.user_id, payload)


@router.get(
    "",
    response_model=list[ProjectResponse],
    summary="List organization projects with pagination (max limit 100)",
)
async def list_projects(
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
    ctx: TenantContext = Depends(require_permission("project:read")),
    db: AsyncSession = Depends(get_db),
) -> list[Project]:
    return await list_projects_scoped(db, ctx.organization_id, page=page, limit=limit)


@router.get(
    "/{project_id}",
    response_model=ProjectResponse,
    summary="Get project by ID (strictly verifies project.organization_id == current_user.organization_id)",
)
async def get_project(
    project_id: UUID,
    ctx: TenantContext = Depends(require_permission("project:read")),
    db: AsyncSession = Depends(get_db),
) -> Project:
    return await get_project_scoped(db, ctx.organization_id, project_id)


@router.patch(
    "/{project_id}",
    response_model=ProjectResponse,
    summary="Update project details",
)
async def update_project(
    project_id: UUID,
    payload: ProjectUpdate,
    ctx: TenantContext = Depends(require_permission("project:update")),
    db: AsyncSession = Depends(get_db),
) -> Project:
    return await update_project_scoped(db, ctx.organization_id, project_id, payload)


@router.delete(
    "/{project_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete project (requires project:delete permission)",
)
async def delete_project(
    project_id: UUID,
    ctx: TenantContext = Depends(require_permission("project:delete")),
    db: AsyncSession = Depends(get_db),
) -> None:
    await delete_project_scoped(db, ctx.organization_id, project_id)
