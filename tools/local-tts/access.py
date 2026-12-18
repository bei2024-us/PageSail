"""Per-installation access codes and durable usage limits for the TTS service."""
import argparse
import hashlib
import os
import secrets
import sqlite3
import time
from contextlib import closing
from pathlib import Path


class Access:
    def __init__(self, path):
        self.path = path
        with closing(sqlite3.connect(path)) as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS codes (
                    digest TEXT PRIMARY KEY, label TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS usage (
                    digest TEXT NOT NULL, minute INTEGER NOT NULL, calls INTEGER NOT NULL,
                    PRIMARY KEY(digest, minute)
                );
            """)

    def issue(self, label, days):
        if not label.strip() or not 1 <= days <= 90:
            raise ValueError("Provide a label and validity of 1 to 90 days")
        token = secrets.token_urlsafe(32)
        digest = hashlib.sha256(token.encode()).hexdigest()
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("INSERT INTO codes VALUES(?,?,?)", (digest, label, int(time.time()) + days * 86400))
        return token

    def revoke(self, label):
        with closing(sqlite3.connect(self.path)) as db, db:
            if not db.execute("DELETE FROM codes WHERE label=?", (label,)).rowcount:
                raise ValueError("Unknown code label")

    def check(self, header, charge=False):
        if not header.startswith("Bearer ") or len(header) != 50:
            return 401
        digest = hashlib.sha256(header[7:].encode()).hexdigest()
        now = int(time.time())
        minute = now // 60
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM codes WHERE digest=? AND expires>?", (digest, now)).fetchone():
                return 401
            if charge:
                db.execute("DELETE FROM usage WHERE minute < ?", (minute - 1439,))
                personal, total, recent = db.execute("""
                    SELECT coalesce(sum(CASE WHEN digest=? THEN calls END),0), coalesce(sum(calls),0),
                           coalesce(sum(CASE WHEN digest=? AND minute=? THEN calls END),0) FROM usage
                """, (digest, digest, minute)).fetchone()
                if recent >= 20 or personal >= 200 or total >= 1000:
                    return 429
                db.execute("""INSERT INTO usage VALUES(?,?,1) ON CONFLICT(digest,minute)
                              DO UPDATE SET calls=calls+1""", (digest, minute))
        return 200


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("db")
    parser.add_argument("action", choices=["issue", "revoke"])
    parser.add_argument("label")
    parser.add_argument("--days", type=int, default=7)
    parser.add_argument("--out", help="Write new code to a new private file")
    args = parser.parse_args()
    os.umask(0o077)
    store = Access(args.db)
    if args.action == "revoke":
        store.revoke(args.label)
    else:
        if not args.out:
            parser.error("issue requires --out")
        with Path(args.out).open("x", encoding="utf8") as dest:
            dest.write(store.issue(args.label, args.days))
