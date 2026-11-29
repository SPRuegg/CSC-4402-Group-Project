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

    def test_billing_quotes_returns_rounding_and_payments(self):
        cases = [
            ('reserved', '2030-01-08 10:00:00', '2030-01-09 10:00:00', None, 1),
            ('active', '2030-01-07 10:00:00', '2030-01-08 10:00:00', '2030-01-10 10:00:00', 3),
            ('completed', '2030-01-07 10:00:00', '2030-01-10 10:00:00', '2030-01-08 10:00:00', 3),
            ('completed', '2030-01-07 10:00:00', '2030-01-08 10:00:00', '2030-01-08 10:00:01', 2),
            ('active', '2030-01-10 10:00:00', '2030-01-10 11:00:00', None, 1),
        ]
        for status, pickup, due, returned, days in cases:
            with self.subTest(status=status, due=due, returned=returned):
                self.connection.execute('DELETE FROM payment')
                self.connection.execute('DELETE FROM rental')
                rental_id = self.rental(status, pickup, due, returned)
                self.connection.execute(
                    "INSERT INTO payment VALUES (1, ?, 1000, ?, 'cash')",
                    (rental_id, pickup),
                )
                self.connection.execute(
                    "INSERT INTO payment VALUES (2, ?, 2000, ?, 'card')",
                    (rental_id, pickup),
                )
                [row] = self.query(3)
                self.assertEqual(row['billed_days'], days)
                self.assertEqual(row['rental_charge_cents'], days * 5000)
                self.assertEqual(row['total_payments'], 3000)
                self.assertEqual(row['remaining_balance_cents'], days * 5000 - 3000)

    def test_details_active_overdue_and_maintenance_results(self):
        first = self.rental('active', '2030-01-08 10:00:00', '2030-01-09 10:00:00')
        self.connection.execute("""INSERT INTO rental VALUES
            (2, 1, 2, '2030-01-10 10:00:00', '2030-01-10 12:00:00', NULL, 5000, 'active')""")
        self.assertEqual(len(self.query(1)), 2)
        active = self.query(2)
        self.assertEqual([r['rental_id'] for r in active], [first, 2])
        self.assertEqual([r['is_overdue'] for r in active], ['Overdue', 'On time'])
        self.connection.execute("""INSERT INTO maintenance VALUES
            (1, 1, 'Service', '2030-01-01 10:00:00', '2030-01-02 10:00:00', 2500),
            (2, 2, 'Repair', '2030-01-09 10:00:00', NULL, 0)""")
        self.assertEqual([r['completion_state'] for r in self.query(5)], ['completed', 'unfinished'])

    def test_cancelled_rentals_have_no_bill(self):
        self.rental('cancelled', '2030-01-08 10:00:00', '2030-01-09 10:00:00')
        self.assertEqual(self.query(3), [])
