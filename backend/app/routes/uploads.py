import io
import os
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError

from app.models.user import User
from app.security.auth import get_current_user


router = APIRouter()

# Where files are kept. In Docker, mount a volume here or the files are lost on rebuild.
UPLOAD_DIR = Path(os.getenv("UPLOAD_DIR", "uploads"))
COVER_DIR = UPLOAD_DIR / "covers"
COVER_DIR.mkdir(parents=True, exist_ok=True)

MAX_UPLOAD_BYTES = 5 * 1024 * 1024        # 5 MB sent by the browser
MAX_PIXELS = 40_000_000                   # refuse "image bombs"
MAX_SIDE = 1600                           # stored size: longest side
ALLOWED_FORMATS = {"JPEG", "PNG", "WEBP", "GIF"}


# Remove a saved cover file. Only ever touches files inside the covers folder.
def remove_upload(url: str | None) -> None:

    if not url or not url.startswith("/uploads/covers/"):
        return

    try:
        (COVER_DIR / Path(url).name).unlink(missing_ok=True)
    except OSError:
        pass


# Upload an image (needs a logged-in user). Returns the url to save on the story.
# The image is checked, rotated by its camera info, shrunk and re-saved as WebP,
# so whatever the browser sent, only a clean image file is ever stored.
@router.post("/uploads/image", status_code=201)
def upload_image(
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user)
):

    data = file.file.read(MAX_UPLOAD_BYTES + 1)

    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail="Image is too large (maximum 5 MB)"
        )

    try:
        image = Image.open(io.BytesIO(data))
        image_format = image.format
        image.verify()
        image = Image.open(io.BytesIO(data))
    except (UnidentifiedImageError, OSError, SyntaxError):
        raise HTTPException(
            status_code=422,
            detail="That file is not a valid image"
        )

    if image_format not in ALLOWED_FORMATS:
        raise HTTPException(
            status_code=415,
            detail="Use a JPG, PNG, WebP or GIF image"
        )

    if image.width * image.height > MAX_PIXELS:
        raise HTTPException(
            status_code=413,
            detail="Image dimensions are too large"
        )

    image = ImageOps.exif_transpose(image)
    image.thumbnail((MAX_SIDE, MAX_SIDE))

    if image.mode not in ("RGB", "RGBA"):
        image = image.convert("RGB")

    name = f"{uuid4().hex}.webp"
    image.save(COVER_DIR / name, "WEBP", quality=85)

    return {
        "url": f"/uploads/covers/{name}",
        "width": image.width,
        "height": image.height
    }