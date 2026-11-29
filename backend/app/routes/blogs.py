from fastapi import APIRouter, Depends, HTTPException, Query
from sqlmodel import Session, text

from app.database.connection import get_session
from app.models.blog import Blog
from app.models.user import User
from app.schemas.blog import (
    BlogCreate, BlogResponse, BlogUpdate,
    CATEGORIES, CATEGORY_MARKER, normalize_category
)
from app.security.auth import get_current_user
from app.routers import highlights
from backend import app
app.include_router(highlights.router)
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
@router.get("/blogs", response_model=list[BlogResponse])
def get_all_blogs(
    limit: int = Query(100, ge=1, le=200),
    skip: int = Query(0, ge=0),
    cursor: int | None = Query(None, ge=1),
    category: str | None = Query(None),
    q: str | None = Query(None, max_length=100),
    session: Session = Depends(get_session)
):

    conditions = []
    params = {"limit": limit}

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

    if not changes or any(v is None for v in changes.values()):
        raise HTTPException(
            status_code=422,
            detail="Provide a non-empty title and/or content"
        )

    for field, value in changes.items():
        setattr(blog, field, value)

    session.add(blog)
    session.commit()
    session.refresh(blog)

    return {
        "blog_id": blog.blog_id,
        "title": blog.title,
        "content": blog.content,
        "category": blog.category,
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

    session.delete(blog)
    session.commit()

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