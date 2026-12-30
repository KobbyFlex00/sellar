"""Where photo files are kept. Each is named by its SHA-256, so it never changes."""

import os
from pathlib import Path


class BlobStore:
    """Vercel's private file storage, used by the live site."""

    def put(self, digest, data):
        from vercel.blob import sync as blob

        blob.put_blob(
            f"{digest}.jpg", data, access="private", content_type="image/jpeg", allow_overwrite=True
        )

    def get(self, digest):
        from vercel.blob import sync as blob

        return blob.get_blob(f"{digest}.jpg", access="private").body


class Folder:
    """A folder on disk, for your own computer."""

    def __init__(self, path):
        self.path = Path(path)

    def put(self, digest, data):
        self.path.mkdir(parents=True, exist_ok=True)
        (self.path / f"{digest}.jpg").write_bytes(data)

    def get(self, digest):
        return (self.path / f"{digest}.jpg").read_bytes()


def from_env():
    if os.environ.get("BLOB_READ_WRITE_TOKEN"):
        return BlobStore()
    return Folder(os.environ.get("PHOTO_DIR") or Path(__file__).parent.parent / ".photos")
