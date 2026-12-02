from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlmodel import Session, func, select

from app.database.connection import get_session
from app.models.follow import Follow
from app.models.user import User
from app.security.auth import get_current_user


router = APIRouter()


# ----------------------------------------------------------------------
# Public profile data (no email, no password hash)
# ----------------------------------------------------------------------

class WriterSummary(BaseModel):
    id: int
    name: str
    username: str
    bio: str | None = None


class FollowStats(BaseModel):
    followers: int
    following: int


# Follower and following counts for one writer
@router.get("/user/{user_id}/follow-stats", response_model=FollowStats)
def get_follow_stats(
    user_id: int,
    session: Session = Depends(get_session)
):

    if not session.get(User, user_id):
        raise HTTPException(status_code=404, detail="User not found")

    followers = session.exec(
        select(func.count()).select_from(Follow).where(
            Follow.following_id == user_id
        )
    ).one()

    following = session.exec(
        select(func.count()).select_from(Follow).where(
            Follow.follower_id == user_id
        )
    ).one()

    return {"followers": followers, "following": following}


# The people who follow this writer
@router.get("/user/{user_id}/followers", response_model=list[WriterSummary])
def get_followers(
    user_id: int,
    limit: int = Query(50, ge=1, le=200),
    skip: int = Query(0, ge=0),
    session: Session = Depends(get_session)
):

    if not session.get(User, user_id):
        raise HTTPException(status_code=404, detail="User not found")

    return session.exec(
        select(User)
        .join(Follow, Follow.follower_id == User.id)
        .where(Follow.following_id == user_id)
        .order_by(User.name, User.id)
        .offset(skip)
        .limit(limit)
    ).all()


# The people this writer follows
@router.get("/user/{user_id}/following", response_model=list[WriterSummary])
def get_following(
    user_id: int,
    limit: int = Query(50, ge=1, le=200),
    skip: int = Query(0, ge=0),
    session: Session = Depends(get_session)
):

    if not session.get(User, user_id):
        raise HTTPException(status_code=404, detail="User not found")

    return session.exec(
        select(User)
        .join(Follow, Follow.following_id == User.id)
        .where(Follow.follower_id == user_id)
        .order_by(User.name, User.id)
        .offset(skip)
        .limit(limit)
    ).all()


# ----------------------------------------------------------------------
# Follow / unfollow (unchanged)
# ----------------------------------------------------------------------

# Follow another user
@router.post("/user/{target_user_id}/follow")
def follow_user(
    target_user_id: int,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)
):

    # Check whether the target user exists
    target_user = session.get(User, target_user_id)

    if not target_user:
        raise HTTPException(
            status_code=404,
            detail="User not found"
        )

    # Prevent users from following themselves
    if target_user_id == current_user.id:
        raise HTTPException(
            status_code=400,
            detail="You cannot follow yourself"
        )

    # Check whether the user is already following this account
    existing_follow = session.exec(
        select(Follow).where(
            (Follow.follower_id == current_user.id) &
            (Follow.following_id == target_user_id)
        )
    ).first()

    if existing_follow:
        raise HTTPException(
            status_code=400,
            detail="You are already following this user"
        )

    # Create the follow relationship
    new_follow = Follow(
        follower_id=current_user.id,
        following_id=target_user_id
    )

    session.add(new_follow)
    session.commit()

    return {"message": "User followed successfully"}


# Unfollow a user
@router.delete("/user/{target_user_id}/follow")
def unfollow_user(
    target_user_id: int,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)
):

    existing_follow = session.exec(
        select(Follow).where(
            (Follow.follower_id == current_user.id) &
            (Follow.following_id == target_user_id)
        )
    ).first()

    if not existing_follow:
        raise HTTPException(
            status_code=409,
            detail="You are not following this user"
        )

    session.delete(existing_follow)
    session.commit()

    return {"message": "User unfollowed successfully"}
