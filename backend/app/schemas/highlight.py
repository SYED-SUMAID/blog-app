from datetime import datetime

from pydantic import BaseModel, Field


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