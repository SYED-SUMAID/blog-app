from datetime import datetime, timezone

from sqlmodel import SQLModel, Field, UniqueConstraint


class Blog(SQLModel, table=True):
    __tablename__ = "blog"

    blog_id: int | None = Field(default=None, primary_key=True)

    title: str
    content: str

    category: str | None = Field(default=None, index=True)

    cover_image: str | None = Field(default=None, max_length=500)

    author_id: int = Field(
        foreign_key="user.id",
        ondelete="CASCADE"
    )

    created_at: datetime = Field(
        default_factory=lambda: datetime.now(timezone.utc)
    )


# A line a reader marked in a story. One row per user, story and range.
# start_offset / end_offset are character positions in the story text the reader saw.
# The quote is stored too, so the highlight is still readable if the story is edited later.
class Highlight(SQLModel, table=True):

    __tablename__ = "highlight"

    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "blog_id",
            "start_offset",
            "end_offset",
            name="unique_user_highlight"
        ),
    )

    id: int | None = Field(default=None, primary_key=True)

    user_id: int = Field(
        foreign_key="user.id",
        ondelete="CASCADE",
        index=True
    )

    blog_id: int = Field(
        foreign_key="blog.blog_id",
        ondelete="CASCADE",
        index=True
    )

    start_offset: int

    end_offset: int

    quote: str

    created_at: datetime = Field(
        default_factory=lambda: datetime.now(timezone.utc)
    )