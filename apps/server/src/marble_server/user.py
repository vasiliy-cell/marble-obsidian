"""GET /user (`docs/backend/API.md` endpoint overview).

The first consumer of SEC-002's `get_current_user` Bearer-auth dependency —
returns the caller's own profile, resolved from the token rather than any
client-supplied id.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from marble_server.auth import get_current_user
from marble_server.models import User

router = APIRouter(tags=["user"])


class UserResponse(BaseModel):
    userId: str
    email: str


@router.get("/user", response_model=UserResponse)
def get_user(user: User = Depends(get_current_user)) -> UserResponse:
    return UserResponse(userId=str(user.id), email=user.email)
