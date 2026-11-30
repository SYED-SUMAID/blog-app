from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
import socket

from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
# Import database functions
from app.database.connection import create_db_and_tables

# Import models so SQLModel knows about all tables
from app.models import User, Blog, Comment, Like, Follow , Highlight, Post

# Import route files
from app.routes import users, blogs, comments, likes, follows
from backend.app.routes import uploads



def add_missing_columns():
    session = next(get_session())
    try:
        session.execute(
            text("ALTER TABLE blog ADD COLUMN IF NOT EXISTS cover_image VARCHAR(500)")
        )
        session.commit()
    finally:
        session.close()

# Run when the application starts
@asynccontextmanager
async def lifespan(app: FastAPI):

    create_db_and_tables()

    yield


# Create FastAPI application
app = FastAPI(
    title="Blog API",
    description="A blog application with authentication",
    version="1.0.0",
    lifespan=lifespan
)


# Allow frontend to communicate with backend

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5500",
        "http://127.0.0.1:5500",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Register API routes
app.include_router(users.router)
app.include_router(blogs.router)
app.include_router(comments.router)
app.include_router(likes.router)
app.include_router(follows.router)
app.include_router(follows.router)
app.include_router(uploads.router)


app.mount("/uploads", StaticFiles(directory=uploads.UPLOAD_DIR), name="uploads")
 
 

# Home endpoint
@app.get("/")
def home():
    return {"message": "Blog API is running"}

@app.get("/health")
def health_check():
    return {
        "status": "healthy",
        "instance": socket.gethostname()
    }

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5500",
        "http://127.0.0.1:5500",
    ],
    allow_origin_regex=r"http://(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+):5500",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)