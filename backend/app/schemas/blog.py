import re
from datetime import datetime

from pydantic import BaseModel, Field, field_validator
from sqlmodel import SQLModel


# Allowed categories (keep in sync with the frontend list)
CATEGORIES = [
    "Technology", "History", "Religion",
    "Fashion", "Markets", "Lifestyle", "General"
]

# The current frontend puts "[[category:Name]]" at the top of the content
CATEGORY_MARKER = re.compile(r"^\s*\[\[category:\s*([A-Za-z]+)\s*\]\]\s*")

# Cover images are only ever files this server saved itself (see routes/uploads.py)
COVER_PATH = re.compile(r"^/uploads/covers/[a-f0-9]{32}\.webp$")


def normalize_category(value: str | None) -> str | None:
    if value is None:
        return None

    for name in CATEGORIES:
        if name.lower() == value.strip().lower():
            return name

    raise ValueError(f"Category must be one of: {', '.join(CATEGORIES)}")


def check_cover_image(value: str | None) -> str | None:
    if value is None or value == "":
        return None

    if not COVER_PATH.match(value):
        raise ValueError("Invalid cover image. Upload it first, then use the returned url")

    return value


# Data required to create a blog
class BlogCreate(BaseModel):
    title: str = Field(min_length=1, max_length=180)
    content: str = Field(min_length=1, max_length=20000)
    category: str | None = None
    cover_image: str | None = None

    @field_validator("category")
    @classmethod
    def check_category(cls, value):
        return normalize_category(value)

    @field_validator("cover_image")
    @classmethod
    def check_cover(cls, value):
        return check_cover_image(value)


# Data allowed when editing a blog (send only the fields to change)
# Send "cover_image": null to remove the cover.
class BlogUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=180)
    content: str | None = Field(default=None, min_length=1, max_length=20000)
    category: str | None = None
    cover_image: str | None = None

    @field_validator("category")
    @classmethod
    def check_category(cls, value):
        return normalize_category(value)

    @field_validator("cover_image")
    @classmethod
    def check_cover(cls, value):
        return check_cover_image(value)


# Data returned by the API
class BlogResponse(SQLModel):
    blog_id: int
    title: str
    content: str
    category: str | None = None
    cover_image: str | None = None
    author_id: int
    author_name: str
    created_at: datetime