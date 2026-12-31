"""On your computer: python wsgi.py. On Vercel, `app` is served directly."""

import logging
import os
from pathlib import Path

from dotenv import load_dotenv

HERE = Path(__file__).parent
load_dotenv(HERE / ".env")
# Public settings of the live Testnet contracts. Anything already set wins.
load_dotenv(HERE / "testnet.env")

if __name__ == "__main__":
    from sellar_api.db import create_database

    create_database(os.environ["DATABASE_URL"])
    # Email accounts and test payments, only when run this way on your computer.
    os.environ.setdefault("EASY_FILE", str(HERE / ".easy.json"))

from sellar_api import create_app  # noqa: E402  (needs the environment first)
from sellar_api.security_log import start_logging  # noqa: E402

start_logging()
app = create_app()

if __name__ == "__main__":
    from waitress import serve

    logging.basicConfig(level=logging.INFO)
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "5000"))
    print(f"Sellar API on http://{host}:{port}")
    serve(app, host=host, port=port, threads=8)
