"""A small Postgres helper. Works on a normal server and on Vercel with Neon."""

from contextlib import contextmanager
from pathlib import Path

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

SCHEMA = Path(__file__).with_name("schema.sql")
LOCK = 7355273  # any fixed number: stops two servers creating tables at once


class Database:
    def __init__(self, url):
        import os

        parts = conninfo_to_dict(url)
        host = parts.get("host", "")
        if os.environ.get("VERCEL") and "sslmode" not in parts and host not in ("127.0.0.1", "localhost"):
            url = make_conninfo(url, sslmode="require")
        self.pool = ConnectionPool(
            url,
            # Nothing is held open while idle, so a free Neon database can sleep.
            min_size=0,
            max_size=5,
            max_idle=60,
            timeout=15,
            # Sleeping servers drop connections, so test each one before use.
            check=ConnectionPool.check_connection,
            open=True,
            kwargs={
                "autocommit": True,
                "row_factory": dict_row,
                # Neon's connection pooler does not keep prepared statements.
                "prepare_threshold": None,
                "connect_timeout": 10,
            },
        )

    def create_tables(self):
        with self.pool.connection() as conn, conn.transaction():
            conn.execute("select pg_advisory_xact_lock(%s)", (LOCK,))
            conn.execute(SCHEMA.read_text(encoding="utf-8"))

    @contextmanager
    def turn(self, places):
        """Hold one of a few places, so no other server uses it at the same time."""
        with self.pool.connection() as conn, conn.transaction():
            for place in range(places):
                got = conn.execute("select pg_try_advisory_xact_lock(%s, %s) as got", (LOCK, place)).fetchone()
                if got["got"]:
                    break
            else:
                place = 0
                conn.execute("select pg_advisory_xact_lock(%s, %s)", (LOCK, place))
            yield place

    @contextmanager
    def lock_key(self, name):
        """Serialize work for a single named key (for example one custodial wallet)."""
        import hashlib

        key_id = int.from_bytes(hashlib.sha256(name.encode("utf-8")).digest()[:8], "big", signed=True)
        with self.pool.connection() as conn, conn.transaction():
            conn.execute("select pg_advisory_xact_lock(%s)", (key_id,))
            yield

    def all(self, query, *args):
        with self.pool.connection() as conn:
            return conn.execute(query, args).fetchall()

    def one(self, query, *args):
        with self.pool.connection() as conn:
            return conn.execute(query, args).fetchone()

    def run(self, query, *args):
        """Returns the number of rows changed."""
        with self.pool.connection() as conn:
            return conn.execute(query, args).rowcount

    def insert(self, table, row, conflict=sql.SQL("")):
        query = sql.SQL("insert into {} ({}) values ({}) {}").format(
            sql.Identifier(table),
            sql.SQL(", ").join(map(sql.Identifier, row)),
            sql.SQL(", ").join(sql.Placeholder() * len(row)),
            conflict,
        )
        return self.run(query, *row.values())

    def upsert(self, table, key, row, where=None):
        """Insert, or replace the row with the same key."""
        changes = sql.SQL(", ").join(
            sql.SQL("{0} = excluded.{0}").format(sql.Identifier(c)) for c in row if c != key
        )
        if where is None:
            clause = sql.SQL("")
        elif isinstance(where, sql.Composable):
            clause = where
        else:
            raise TypeError("upsert where clause must be a psycopg.sql.Composable")
        conflict = sql.SQL("on conflict ({}) do update set {} {}").format(
            sql.Identifier(key), changes, clause
        )
        return self.insert(table, row, conflict)


def create_database(url):
    """For your own computer: make the database named in the URL if it is missing."""
    parts = conninfo_to_dict(url)
    name = parts["dbname"]
    with psycopg.connect(make_conninfo(url, dbname="postgres"), autocommit=True) as conn:
        if not conn.execute("select 1 from pg_database where datname = %s", (name,)).fetchone():
            conn.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
