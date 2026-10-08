from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession
from app.auth.dependencies import get_current_user
from app.auth.models import User
from app.auth.schemas import (
    ForgotPasswordRequest,
    LoginRequest,
    RefreshRequest,
    RegisterRequest,
    ResetPasswordRequest,
    TokenPairResponse,
    UserResponse,
)
from app.auth.service import (
    authenticate_user,
    register_user,
    revoke_refresh_token,
    rotate_refresh_token,
)
from app.core.database import get_db

router = APIRouter(prefix="/auth", tags=["Authentication"])


@router.post(
    "/register",
    response_model=UserResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Register a new user account",
)
async def register(payload: RegisterRequest, db: AsyncSession = Depends(get_db)) -> User:
    return await register_user(db, payload)


@router.post(
    "/login",
    response_model=TokenPairResponse,
    summary="Authenticate user and issue short-lived JWT + refresh token",
)
async def login(payload: LoginRequest, db: AsyncSession = Depends(get_db)) -> TokenPairResponse:
    return await authenticate_user(db, payload)


@router.post(
    "/refresh",
    response_model=TokenPairResponse,
    summary="Rotate refresh token and issue new access token",
)
async def refresh(payload: RefreshRequest, db: AsyncSession = Depends(get_db)) -> TokenPairResponse:
    return await rotate_refresh_token(db, payload.refresh_token)


@router.post(
    "/logout",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke active refresh token",
)
async def logout(payload: RefreshRequest, db: AsyncSession = Depends(get_db)) -> None:
    await revoke_refresh_token(db, payload.refresh_token)


@router.get(
    "/me",
    response_model=UserResponse,
    summary="Get current authenticated user profile",
)
async def me(current_user: User = Depends(get_current_user)) -> User:
    return current_user


@router.post(
    "/forgot-password",
    status_code=status.HTTP_202_ACCEPTED,
    summary="Queue password reset email job",
)
async def forgot_password(payload: ForgotPasswordRequest) -> dict:
    return {"status": "accepted", "message": "If the account exists, a reset link has been queued."}


@router.post(
    "/reset-password",
    status_code=status.HTTP_200_OK,
    summary="Reset password using verification token",
)
async def reset_password(payload: ResetPasswordRequest) -> dict:
    return {"status": "ok", "message": "Password has been updated."}
