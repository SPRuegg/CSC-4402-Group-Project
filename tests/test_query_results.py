"""Regression checks for the executable submission queries."""

from pathlib import Path
import sqlite3
import unittest

from tests.test_queries import read_queries


class QueryResultsTests(unittest.TestCase):
    def setUp(self):
        self.connection = sqlite3.connect(":memory:")
        self.addCleanup(self.connection.close)
        self.connection.row_factory = sqlite3.Row
        self.connection.executescript(
            (Path(__file__).resolve().parents[1] / "sql/schema.sql").read_text()
        )
        self.connection.executescript("""
            INSERT INTO customer VALUES (1, 'Driver', 'a@b.c', '555', 'L1');
            INSERT INTO vehicle_category VALUES (1, 'Compact', 5000);
            INSERT INTO vehicle VALUES
                (1, 1, 'VIN1', 'REG1', 'Honda', 'Civic', 2020, 0),
                (2, 1, 'VIN2', 'REG2', 'Honda', 'Civic', 2020, 0);
        """)
        self.parameters = {
            "REFERENCE_TIME": "2030-01-10 12:00:00",
            "PICKUP_DATE": "2030-01-10 10:00:00",
            "DROPOFF_DATE": "2030-01-11 10:00:00",
        }

    def rental(self, status, pickup, due, returned=None):
        return self.connection.execute(
            """INSERT INTO rental (
                customer_id, vehicle_id, pickup_at, due_at, returned_at,
                agreed_daily_rate_cents, status
            ) VALUES (1, 1, ?, ?, ?, 5000, ?)""",
            (pickup, due, returned, status),
        ).lastrowid

    def query(self, number):
        return [dict(row) for row in self.connection.execute(
            read_queries()[number - 1], self.parameters
        )]

    def test_availability_boundaries_and_statuses(self):
        cases = [
            ('completed', '2030-01-08 10:00:00', '2030-01-09 10:00:00', '2030-01-10 10:00:00', True),
            ('completed', '2030-01-08 10:00:00', '2030-01-09 10:00:00', '2030-01-10 10:00:01', False),
            ('active', '2030-01-08 10:00:00', '2030-01-10 10:00:00', None, True),
            ('active', '2030-01-08 10:00:00', '2030-01-09 10:00:00', '2030-01-10 11:00:00', False),
            ('reserved', '2030-01-11 10:00:00', '2030-01-12 10:00:00', None, True),
            ('reserved', '2030-01-10 11:00:00', '2030-01-12 10:00:00', None, False),
            ('cancelled', '2030-01-10 11:00:00', '2030-01-12 10:00:00', None, True),
        ]
        for status, pickup, due, returned, available in cases:
            with self.subTest(status=status, returned=returned, pickup=pickup):
                self.connection.execute('DELETE FROM rental')
                self.rental(status, pickup, due, returned)
                ids = [row['vehicle_id'] for row in self.query(4)]
                self.assertEqual(1 in ids, available)
                self.assertIn(2, ids)

    def test_only_unfinished_maintenance_blocks_its_vehicle(self):
        self.connection.execute("""INSERT INTO maintenance VALUES
            (1, 1, 'Service', '2030-01-09 10:00:00', NULL, 0)""")
        self.assertEqual([r['vehicle_id'] for r in self.query(4)], [2])
        self.connection.execute("UPDATE maintenance SET completed_at = '2030-01-10 11:00:00'")
        self.assertEqual([r['vehicle_id'] for r in self.query(4)], [1, 2])
