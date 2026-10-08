from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.auth.dependencies import TenantContext, require_permission
from app.core.database import get_db
from app.projects.service import get_project_scoped
from app.tasks.models import Task
from app.tasks.schemas import TaskCreate, TaskResponse, TaskUpdate

router = APIRouter(tags=["Tasks"])


@router.post(
    "/projects/{project_id}/tasks",
    response_model=TaskResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a task inside an organization-scoped project",
)
async def create_task(
    project_id: UUID,
    payload: TaskCreate,
    ctx: TenantContext = Depends(require_permission("task:create")),
    db: AsyncSession = Depends(get_db),
) -> Task:
    project = await get_project_scoped(db, ctx.organization_id, project_id)
    task = Task(
        organization_id=ctx.organization_id,
        project_id=project.id,
        title=payload.title,
        description=payload.description,
        status=payload.status,
        priority=payload.priority,
        assigned_to=payload.assigned_to,
        created_by=ctx.user_id,
    )
    db.add(task)
    await db.flush()
    return task


@router.get(
    "/projects/{project_id}/tasks",
    response_model=list[TaskResponse],
    summary="List tasks inside a project with pagination",
)
async def list_project_tasks(
    project_id: UUID,
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
    ctx: TenantContext = Depends(require_permission("task:read")),
    db: AsyncSession = Depends(get_db),
) -> list[Task]:
    project = await get_project_scoped(db, ctx.organization_id, project_id)
    offset = (page - 1) * limit
    stmt = (
        select(Task)
        .where(
            Task.project_id == project.id,
            Task.organization_id == ctx.organization_id,
        )
        .order_by(Task.created_at.desc())
        .offset(offset)
        .limit(limit)
    )
    return list((await db.execute(stmt)).scalars().all())


async def _get_task_dual_verified(
    db: AsyncSession, organization_id: UUID, task_id: UUID
) -> Task:
    stmt = select(Task).where(
        Task.id == task_id,
        Task.organization_id == organization_id,
    )
    task = (await db.execute(stmt)).scalar_one_or_none()
    if not task:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "TASK_NOT_FOUND", "message": "Task was not found"},
        )
    await get_project_scoped(db, organization_id, task.project_id)
    return task


@router.get(
    "/tasks/{task_id}",
    response_model=TaskResponse,
    summary="Get task by ID (verifies both task.organization_id and project.organization_id)",
)
async def get_task(
    task_id: UUID,
    ctx: TenantContext = Depends(require_permission("task:read")),
    db: AsyncSession = Depends(get_db),
) -> Task:
    return await _get_task_dual_verified(db, ctx.organization_id, task_id)


@router.patch(
    "/tasks/{task_id}",
    response_model=TaskResponse,
    summary="Update task status, priority, or details",
)
async def update_task(
    task_id: UUID,
    payload: TaskUpdate,
    ctx: TenantContext = Depends(require_permission("task:update")),
    db: AsyncSession = Depends(get_db),
) -> Task:
    task = await _get_task_dual_verified(db, ctx.organization_id, task_id)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(task, field, value)
    await db.flush()
    return task


@router.delete(
    "/tasks/{task_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete task (requires task:delete permission)",
)
async def delete_task(
    task_id: UUID,
    ctx: TenantContext = Depends(require_permission("task:delete")),
    db: AsyncSession = Depends(get_db),
) -> None:
    task = await _get_task_dual_verified(db, ctx.organization_id, task_id)
    await db.delete(task)
    await db.flush()
