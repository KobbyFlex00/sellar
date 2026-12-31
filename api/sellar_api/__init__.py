"""Sellar API: catalogue, profiles and trade paperwork. It never holds funds."""

import os

from flask import Flask, jsonify
from flask_cors import CORS
from psycopg import DataError
from werkzeug.exceptions import HTTPException

from .rates import Rates
from .sync import Syncer
from .validate import ApiError


def create_app(db=None, chain=None, photos=None, easy=None, rates=None):
    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = 64 * 1024

    if db is None:
        from .db import Database

        db = Database(os.environ["DATABASE_URL"])
        db.create_tables()
    if chain is None:
        from .chain import Chain

        chain = Chain.from_env()
    if photos is None:
        from .photos import from_env

        photos = from_env()

    if easy is None:
        from .easy import Easy

        easy = Easy.from_env(db.turn)

    app.db = db
    app.easy = easy  # None unless email accounts are switched on
    app.rates = rates or Rates()
    app.chain = chain
    app.photos = photos
    app.syncer = Syncer(db, chain)

    # Only needed when the website is on a different address from the API.
    origins = os.environ.get("WEB_ORIGINS", "").replace(",", " ").split()
    if origins:
        CORS(
            app,
            origins=origins,
            methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
            allow_headers=["Authorization", "Content-Type"],
        )

    @app.after_request
    def security_headers(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        if "Cache-Control" not in response.headers:
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.errorhandler(ApiError)
    def api_error(err):
        return jsonify(error=err.message), err.status

    @app.errorhandler(DataError)
    @app.errorhandler(UnicodeEncodeError)
    def unstorable(err):
        return jsonify(error="That contains characters we can't accept."), 400

    @app.errorhandler(HTTPException)
    def http_error(err):
        return jsonify(error=err.description), err.code

    @app.errorhandler(Exception)
    def unexpected(err):
        app.logger.exception("Unhandled error")
        return jsonify(error="Something went wrong on our side."), 500

    from .routes import bp

    from .money_routes import bp as money_bp

    app.register_blueprint(bp, url_prefix="/api")
    app.register_blueprint(money_bp, url_prefix="/api")
    return app
