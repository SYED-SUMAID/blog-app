from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, func, select, text

from app.database.connection import get_session
from app.models.blog import Blog, Highlight
from app.models.user import User
from app.routes.uploads import remove_upload
from app.schemas.blog import (
    BlogCreate, BlogResponse, BlogUpdate,
    CATEGORIES, CATEGORY_MARKER, normalize_category
)
from app.security.auth import get_current_user

router = APIRouter()


# Turn user text into a safe ILIKE pattern ("50%" must not act as a wildcard)
def like_pattern(text_value: str) -> str:
    escaped = (
        text_value.replace("\\", "\\\\")
        .replace("%", "\\%")
        .replace("_", "\\_")
    )
    return f"%{escaped}%"


# Blog joined with the author's name
BLOG_SQL = """
    SELECT
        b.blog_id,
        b.title,
        b.content,
        b.category,
        b.cover_image,
        b.author_id,
        b.created_at,
        u.name AS author_name
    FROM blog b
    JOIN "user" u ON u.id = b.author_id
"""

# Blogs from the authors the current user follows
FEED_SQL = BLOG_SQL + """
    JOIN userfollow f ON f.following_id = b.author_id
    WHERE f.follower_id = :follower_id
"""


# Create a blog
@router.post("/blog", response_model=BlogResponse, status_code=201)
def create_blog(
    blog_data: BlogCreate,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)
):

    category = blog_data.category

    # Old frontend: pull the category out of the "[[category:Name]]" line
    if category is None:
        match = CATEGORY_MARKER.match(blog_data.content)
        if match:
            try:
                category = normalize_category(match.group(1))
            except ValueError:
                category = None

    new_blog = Blog(
        title=blog_data.title,
        content=blog_data.content,
        category=category,
        cover_image=blog_data.cover_image,
        author_id=current_user.id
    )

    session.add(new_blog)
    session.commit()
    session.refresh(new_blog)

    return {
        "blog_id": new_blog.blog_id,
        "title": new_blog.title,
        "content": new_blog.content,
        "category": new_blog.category,
        "cover_image": new_blog.cover_image,
        "author_id": new_blog.author_id,
        "author_name": current_user.name,
        "created_at": new_blog.created_at
    }


# Get blogs, newest first.
#   /blogs?limit=8                    -> the 8 newest stories
#   /blogs?limit=8&cursor=<blog_id>   -> the 8 stories older than that blog_id (endless scroll)
#   /blogs?limit=8&skip=16            -> old style offset paging, still works
#   /blogs?category=Technology        -> only stories in that category
#   /blogs?q=word                     -> search title, story text, author name/username, category
#   /blogs?author_id=3                -> only stories written by that writer (profile page)
@router.get("/blogs", response_model=list[BlogResponse])
def get_all_blogs(
    limit: int = Query(100, ge=1, le=200),
    skip: int = Query(0, ge=0),
    cursor: int | None = Query(None, ge=1),
    category: str | None = Query(None),
    author_id: int | None = Query(None, ge=1),
    q: str | None = Query(None, max_length=100),
    session: Session = Depends(get_session)
):

    conditions = []
    params = {"limit": limit}

    if author_id is not None:
        conditions.append("b.author_id = :author_id")
        params["author_id"] = author_id

    if category:
        try:
            params["category"] = normalize_category(category)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error))
        conditions.append("b.category = :category")

    if q and q.strip():
        conditions.append(
            "(b.title ILIKE :q OR b.content ILIKE :q OR u.name ILIKE :q "
            "OR u.username ILIKE :q OR b.category ILIKE :q)"
        )
        params["q"] = like_pattern(q.strip())

    if cursor is not None:
        conditions.append("b.blog_id < :cursor")
        params["cursor"] = cursor

    where = " WHERE " + " AND ".join(conditions) if conditions else ""
    sql = BLOG_SQL + where + " ORDER BY b.blog_id DESC LIMIT :limit"

    if cursor is None:
        sql += " OFFSET :skip"
        params["skip"] = skip

    rows = session.exec(text(sql), params=params).mappings().all()

    return [dict(row) for row in rows]


# List the categories, with how many stories each one has
@router.get("/categories")
def get_categories(session: Session = Depends(get_session)):

    rows = session.exec(
        text("SELECT category, COUNT(*) AS n FROM blog WHERE category IS NOT NULL GROUP BY category")
    ).all()

    counts = {row[0]: row[1] for row in rows}

    return [{"name": name, "count": counts.get(name, 0)} for name in CATEGORIES]


# Get one blog
@router.get("/blog/{blog_id}", response_model=BlogResponse)
def get_blog(
    blog_id: int,
    session: Session = Depends(get_session)
):

    row = session.exec(
        text(BLOG_SQL + " WHERE b.blog_id = :blog_id").bindparams(blog_id=blog_id)
    ).mappings().first()

    if not row:
        raise HTTPException(status_code=404, detail="Blog not found")

    return dict(row)


# Edit a blog (only the author can; send only the fields to change)
@router.patch("/blog/{blog_id}", response_model=BlogResponse)
def update_blog(
    blog_id: int,
    blog_data: BlogUpdate,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)
):

    blog = session.get(Blog, blog_id)

    if not blog:
        raise HTTPException(status_code=404, detail="Blog not found")

    if blog.author_id != current_user.id:
        raise HTTPException(
            status_code=403,
            detail="You cannot edit another user's blog"
        )

    changes = blog_data.model_dump(exclude_unset=True)
    old_cover = blog.cover_image

    # cover_image may be null (that removes the cover); the other fields may not
    if not changes or any(v is None for k, v in changes.items() if k != "cover_image"):
        raise HTTPException(
            status_code=422,
            detail="Provide a non-empty title and/or content"
        )

    for field, value in changes.items():
        setattr(blog, field, value)

    session.add(blog)
    session.commit()
    session.refresh(blog)

    if old_cover and old_cover != blog.cover_image:
        remove_upload(old_cover)

    return {
        "blog_id": blog.blog_id,
        "title": blog.title,
        "content": blog.content,
        "category": blog.category,
        "cover_image": blog.cover_image,
        "author_id": blog.author_id,
        "author_name": current_user.name,
        "created_at": blog.created_at
    }


# Delete a blog
@router.delete("/blog/{blog_id}")
def delete_blog(
    blog_id: int,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)
):

    blog = session.get(Blog, blog_id)

    if not blog:
        raise HTTPException(status_code=404, detail="Blog not found")

    if blog.author_id != current_user.id:
        raise HTTPException(
            status_code=403,
            detail="You cannot delete another user's blog"
        )

    cover = blog.cover_image

    session.delete(blog)
    session.commit()

    remove_upload(cover)

    return {"message": "Blog deleted successfully"}


# Following feed, newest first, same cursor idea as /blogs
@router.get("/feed", response_model=list[BlogResponse])
def get_feed(
    limit: int = Query(default=10, ge=1, le=50),
    skip: int = Query(default=0, ge=0),
    cursor: int | None = Query(default=None, ge=1),
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)
):

    params = {"follower_id": current_user.id, "limit": limit}

    if cursor is not None:
        sql = FEED_SQL + " AND b.blog_id < :cursor ORDER BY b.blog_id DESC LIMIT :limit"
        params["cursor"] = cursor
    else:
        sql = FEED_SQL + " ORDER BY b.blog_id DESC LIMIT :limit OFFSET :skip"
        params["skip"] = skip

    rows = session.exec(text(sql), params=params).mappings().all()

    return [dict(row) for row in rows]


# ----------------------------------------------------------------------
# Highlights: lines a reader marked in a story (saved per user)
# ----------------------------------------------------------------------

class HighlightCreate(BaseModel):
    blog_id: int = Field(ge=1)
    start: int = Field(ge=0)
    end: int = Field(ge=1)
    quote: str = Field(min_length=1, max_length=700)


class HighlightResponse(BaseModel):
    id: int
    blog_id: int
    start: int
    end: int
    quote: str
    title: str
    author: str
    created_at: datetime


# Stops one account from filling the table
MAX_HIGHLIGHTS_PER_USER = 2000

# The reader's highlights joined with the story title and its author's name
HIGHLIGHT_SQL = """
    SELECT
        h.id,
        h.blog_id,
        h.start_offset AS "start",
        h.end_offset AS "end",
        h.quote,
        h.created_at,
        b.title,
        u.name AS author
    FROM highlight h
    JOIN blog b ON b.blog_id = h.blog_id
    JOIN "user" u ON u.id = b.author_id
    WHERE h.user_id = :user_id
    ORDER BY h.created_at DESC, h.id DESC
"""


def highlight_response(highlight: Highlight, session: Session) -> dict:

    blog = session.get(Blog, highlight.blog_id)
    author = session.get(User, blog.author_id) if blog else None

    return {
        "id": highlight.id,
        "blog_id": highlight.blog_id,
        "start": highlight.start_offset,
        "end": highlight.end_offset,
        "quote": highlight.quote,
        "title": blog.title if blog else "",
        "author": author.name if author else "",
        "created_at": highlight.created_at
    }


# Get the current user's highlights, newest first
@router.get("/me/highlights", response_model=list[HighlightResponse])
def get_my_highlights(
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)
):

    rows = session.exec(
        text(HIGHLIGHT_SQL).bindparams(user_id=current_user.id)
    ).mappings().all()

    return [dict(row) for row in rows]


# Save a highlight. Sending the same story and range again returns the one already saved.
@router.post(
    "/me/highlights",
    response_model=HighlightResponse,
    status_code=201
)
def create_highlight(
    data: HighlightCreate,
    response: Response,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)
):

    if data.end <= data.start:
        raise HTTPException(
            status_code=422,
            detail="end must be after start"
        )

    blog = session.get(Blog, data.blog_id)

    if not blog:
        raise HTTPException(
            status_code=404,
            detail="Blog not found"
        )

    def find_existing():
        return session.exec(
            select(Highlight).where(
                (Highlight.user_id == current_user.id) &
                (Highlight.blog_id == data.blog_id) &
                (Highlight.start_offset == data.start) &
                (Highlight.end_offset == data.end)
            )
        ).first()

    existing = find_existing()

    if existing:
        response.status_code = 200
        return highlight_response(existing, session)

    total = session.exec(
        select(func.count()).select_from(Highlight).where(
            Highlight.user_id == current_user.id
        )
    ).one()

    if total >= MAX_HIGHLIGHTS_PER_USER:
        raise HTTPException(
            status_code=400,
            detail="Highlight limit reached"
        )

    new_highlight = Highlight(
        user_id=current_user.id,
        blog_id=data.blog_id,
        start_offset=data.start,
        end_offset=data.end,
        quote=data.quote
    )

    session.add(new_highlight)

    try:
        session.commit()
    except IntegrityError:
        # Two devices saved the same line at the same moment
        session.rollback()
        existing = find_existing()
        if not existing:
            raise
        response.status_code = 200
        return highlight_response(existing, session)

    session.refresh(new_highlight)

    return highlight_response(new_highlight, session)


# Remove one of your own highlights
@router.delete("/me/highlights/{highlight_id}", status_code=204)
def delete_highlight(
    highlight_id: int,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)
):

    highlight = session.get(Highlight, highlight_id)

    if not highlight or highlight.user_id != current_user.id:
        raise HTTPException(
            status_code=404,
            detail="Highlight not found"
        )

    session.delete(highlight)
    session.commit()

    return Response(status_code=204)