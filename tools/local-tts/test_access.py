from contextlib import closing
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from access import Access


class AccessTests(unittest.TestCase):
    def test_expiry_revocation_and_restart(self):
        with tempfile.TemporaryDirectory() as directory, patch("access.time.time") as clock:
            clock.return_value = 0
            path = Path(directory) / "access.db"
            store = Access(path)
            token = "Bearer " + store.issue("tablet", 1)
            self.assertEqual(store.check("Bearer invalid"), 401)
            self.assertEqual(Access(path).check(token), 200)
            clock.return_value = 86400
            self.assertEqual(store.check(token), 401)
            store.revoke("tablet")
            clock.return_value = 1
            self.assertEqual(store.check(token), 401)

    def test_persistent_per_code_and_global_limits(self):
        with tempfile.TemporaryDirectory() as directory, patch("access.time.time") as clock:
            clock.return_value = 0
            path = Path(directory) / "access.db"
            store = Access(path)
            token = "Bearer " + store.issue("tablet", 5)
            for minute in range(10):
                clock.return_value = 60 * minute
                for _ in range(20):
                    self.assertEqual(store.check(token, charge=True), 200)
                self.assertEqual(Access(path).check(token, charge=True), 429)
            clock.return_value += 60
            self.assertEqual(store.check(token, charge=True), 429)
            with closing(sqlite3.connect(path)) as db, db:
                db.execute("INSERT INTO usage VALUES('other',0,800)")
            second = "Bearer " + store.issue("second", 5)
            self.assertEqual(store.check(second, charge=True), 429)
            clock.return_value = 2 * 86400
            self.assertEqual(store.check(second, charge=True), 200)
