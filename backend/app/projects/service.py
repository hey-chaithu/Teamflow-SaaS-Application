from uuid import UUID
from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.projects.models import Project
from app.projects.schemas import ProjectCreate, ProjectUpdate


async def create_project_scoped(
    db: AsyncSession, organization_id: UUID, user_id: UUID, payload: ProjectCreate
) -> Project:
    project = Project(
        organization_id=organization_id,
        name=payload.name,
        description=payload.description,
        created_by=user_id,
    )
    db.add(project)
    await db.flush()
    return project


async def list_projects_scoped(
    db: AsyncSession, organization_id: UUID, page: int, limit: int
) -> list[Project]:
    offset = (page - 1) * limit
    stmt = (
        select(Project)
        .where(Project.organization_id == organization_id)
        .order_by(Project.created_at.desc())
        .offset(offset)
        .limit(limit)
    )
    return list((await db.execute(stmt)).scalars().all())


async def get_project_scoped(
    db: AsyncSession, organization_id: UUID, project_id: UUID
) -> Project:
    stmt = select(Project).where(
        Project.id == project_id,
        Project.organization_id == organization_id,
    )
    project = (await db.execute(stmt)).scalar_one_or_none()
    if not project:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "PROJECT_NOT_FOUND", "message": "Project was not found"},
        )
    return project


async def update_project_scoped(
    db: AsyncSession, organization_id: UUID, project_id: UUID, payload: ProjectUpdate
) -> Project:
    project = await get_project_scoped(db, organization_id, project_id)
    if payload.name is not None:
        project.name = payload.name
    if payload.description is not None:
        project.description = payload.description
    await db.flush()
    return project


async def delete_project_scoped(
    db: AsyncSession, organization_id: UUID, project_id: UUID
) -> None:
    project = await get_project_scoped(db, organization_id, project_id)
    await db.delete(project)
    await db.flush()
