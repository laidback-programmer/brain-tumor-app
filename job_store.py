"""Small durable job registry for a single inference worker."""
from __future__ import annotations

import hashlib
from contextlib import contextmanager
import secrets
import shutil
import sqlite3
import threading
import time
from pathlib import Path

TERMINAL = ("completed", "failed", "cancelled")


class JobStore:
    def __init__(self, root: Path, capacity: int, ttl: int):
        self.root, self.capacity, self.ttl = root, capacity, ttl
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.lock = threading.RLock()
        self.database = root / "jobs.sqlite3"
        with self.connect() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, stage TEXT NOT NULL,
                threshold REAL NOT NULL, created REAL NOT NULL, updated REAL NOT NULL,
                message TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0)""")
            if "progress" not in {row["name"] for row in db.execute("PRAGMA table_info(jobs)")}:
                db.execute("ALTER TABLE jobs ADD COLUMN progress REAL")

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.database, timeout=30)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def recover(self):
        # Interrupted computations are explicit failures, never fabricated results.
        with self.lock, self.connect() as db:
            rows = db.execute("SELECT id FROM jobs WHERE stage NOT IN (?, ?, ?)", TERMINAL).fetchall()
            for row in rows:
                shutil.rmtree(self.root / row["id"], ignore_errors=True)
            db.execute("""UPDATE jobs SET stage='failed', updated=?, message=?
                WHERE stage NOT IN (?, ?, ?)""",
                (time.time(), "The service restarted. Please submit the scans again.", *TERMINAL))

    def admit(self):
        with self.lock, self.connect() as db:
            count = db.execute("SELECT COUNT(*) FROM jobs WHERE stage NOT IN (?, ?, ?)", TERMINAL).fetchone()[0]
            if count >= self.capacity:
                return None
            job_id, token = secrets.token_hex(16), secrets.token_urlsafe(32)
            now = time.time()
            db.execute("INSERT INTO jobs (id, token_hash, stage, threshold, created, updated) VALUES (?, ?, 'uploading', 0.5, ?, ?)",
                       (job_id, hashlib.sha256(token.encode()).hexdigest(), now, now))
            (self.root / job_id / "inputs").mkdir(parents=True, mode=0o700)
            return job_id, token

    def get(self, job_id):
        with self.lock, self.connect() as db:
            row = db.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
            if row is None or (row["stage"] in TERMINAL and time.time() - row["updated"] >= self.ttl):
                return None
            return dict(row)

    def authorize(self, job_id, token):
        row = self.get(job_id)
        digest = hashlib.sha256(token.encode()).hexdigest()
        return row if row and secrets.compare_digest(row["token_hash"], digest) else None

    def update(self, job_id, stage, message=None, threshold=None, progress=None):
        with self.lock, self.connect() as db:
            db.execute("UPDATE jobs SET stage=?, message=?, updated=?, threshold=COALESCE(?, threshold), progress=? WHERE id=?",
                       (stage, message, time.time(), threshold, progress, job_id))

    def cancel(self, job_id):
        with self.lock, self.connect() as db:
            db.execute("UPDATE jobs SET cancel_requested=1 WHERE id=? AND stage NOT IN (?, ?, ?)",
                       (job_id, *TERMINAL))

    def discard(self, job_id):
        with self.lock, self.connect() as db:
            shutil.rmtree(self.root / job_id, ignore_errors=True)
            db.execute("DELETE FROM jobs WHERE id=?", (job_id,))

    def cleanup(self):
        with self.lock, self.connect() as db:
            rows = db.execute("SELECT id FROM jobs WHERE stage IN (?, ?, ?) AND updated <= ?",
                              (*TERMINAL, time.time() - self.ttl)).fetchall()
            for row in rows:
                shutil.rmtree(self.root / row["id"], ignore_errors=True)
                db.execute("DELETE FROM jobs WHERE id=?", (row["id"],))
