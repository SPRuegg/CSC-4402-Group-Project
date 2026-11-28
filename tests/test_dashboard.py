import sqlite3
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from app import create_app
from db import get_db


class DashboardTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)

        self.app = create_app({
            "TESTING": True,
            "DATABASE": str(Path(self.temp.name) / "test.sqlite3"),
        })
        self.client = self.app.test_client()

        with self.app.app_context():
            schema = Path(__file__).resolve().parents[1] / "sql" / "schema.sql"
            get_db().executescript(schema.read_text(encoding="utf-8"))

        # One shared clock for every module that reads the current time.
        self.now = datetime(2030, 1, 10, 12, 0, 0)
        for target in (
            "features.dashboard.dashboard._utc_now", "features.reservations.rentals._utc_now",
            "features.payments.billing._utc_now", "features.maintenance.maintenance._utc_now",
        ):
            clock = patch(target, side_effect=lambda: self.now)
            clock.start()
            self.addCleanup(clock.stop)

    def seed(self):
        self.write_script("""
            INSERT INTO customer (
                customer_id, full_name, email, phone, driver_license_no
            ) VALUES (1, 'Ada Driver', 'ada@example.com', '555', 'L1');

            INSERT INTO vehicle_category (
                category_id, category_name, standard_daily_rate_cents
            ) VALUES (1, 'Compact', 5000);

            INSERT INTO vehicle (
                vehicle_id, category_id, vin, registration_no,
                make, model, model_year, odometer_km
            ) VALUES (1, 1, 'VIN1', 'REG1', 'Honda', 'Civic', 2020, 100),
                     (2, 1, 'VIN2', 'REG2', 'Toyota', 'Camry', 2021, 200),
                     (3, 1, 'VIN3', 'REG3', 'Kia', 'Rio', 2022, 300);
        """)

    def write_script(self, sql):
        with self.app.app_context():
            get_db().executescript(sql)

    def add_rental(self, vehicle_id, status, pickup, due, returned=None):
        with self.app.app_context():
            connection = get_db()
            cursor = connection.execute(
                """
                INSERT INTO rental (
                    customer_id, vehicle_id, pickup_at, due_at,
                    returned_at, agreed_daily_rate_cents, status
                ) VALUES (1, ?, ?, ?, ?, 5000, ?)
                """,
                (vehicle_id, pickup, due, returned, status),
            )
            connection.commit()
            return cursor.lastrowid

    def dashboard(self):
        response = self.client.get("/api/dashboard")
        self.assertEqual(response.status_code, 200, response.get_json())
        return response.get_json()["dashboard"]

    def available_ids(self, data=None):
        data = data or self.dashboard()
        return sorted(v["vehicle_id"] for v in data["available_vehicles"])

    def test_empty_database(self):
        data = self.dashboard()
        self.assertEqual(data["active_rentals"], [])
        self.assertEqual(data["available_vehicles"], [])
        self.assertEqual(data["available_by_category"], [])
        self.assertEqual(data["maintenance_vehicles"], [])
        self.assertEqual(data["summary"], {
            "active_rentals": 0,
            "overdue_rentals": 0,
            "available_vehicles": 0,
            "vehicles_in_maintenance": 0,
            "total_vehicles": 0,
        })
        self.assertEqual(data["as_of"], "2030-01-10 12:00:00")

    def test_values_match_database_records(self):
        self.seed()
        rental_id = self.add_rental(
            1, "active", "2030-01-09 10:00:00", "2030-01-11 10:00:00"
        )
        self.add_rental(
            2, "reserved", "2030-01-15 10:00:00", "2030-01-16 10:00:00"
        )
        self.write_script("""
            INSERT INTO maintenance (
                vehicle_id, service_type, started_at, cost_cents
            ) VALUES (3, 'Oil change', '2030-01-10 09:00:00', 4500);
        """)

        data = self.dashboard()

        [active] = data["active_rentals"]
        self.assertEqual(active["rental_id"], rental_id)
        self.assertEqual(active["customer_name"], "Ada Driver")
        self.assertEqual(active["registration_no"], "REG1")
        self.assertEqual(active["due_at"], "2030-01-11 10:00:00")
        self.assertFalse(active["is_overdue"])

        [available] = data["available_vehicles"]
        self.assertEqual(available["vehicle_id"], 2)
        self.assertEqual(available["category_name"], "Compact")
        self.assertEqual(available["standard_daily_rate_cents"], 5000)
        self.assertEqual(
            available["next_reservation_at"], "2030-01-15 10:00:00"
        )

        [job] = data["maintenance_vehicles"]
        self.assertEqual(job["vehicle_id"], 3)
        self.assertEqual(job["service_type"], "Oil change")
        self.assertEqual(job["cost_cents"], 4500)

        self.assertEqual(data["summary"], {
            "active_rentals": 1,
            "overdue_rentals": 0,
            "available_vehicles": 1,
            "vehicles_in_maintenance": 1,
            "total_vehicles": 3,
        })

    def test_overdue_only_after_due_time_while_active(self):
        self.seed()
        due = "2030-01-10 12:00:00"
        active = self.add_rental(1, "active", "2030-01-09 12:00:00", due)
        # Past-due rentals that are not active are never overdue or listed.
        self.add_rental(
            2, "reserved", "2030-01-08 12:00:00", "2030-01-09 12:00:00"
        )
        self.add_rental(
            2, "completed", "2030-01-01 12:00:00", "2030-01-02 12:00:00",
            returned="2030-01-03 12:00:00",
        )
        self.add_rental(
            3, "cancelled", "2030-01-04 12:00:00", "2030-01-05 12:00:00"
        )

        cases = [
            (datetime(2030, 1, 10, 11, 59, 59), False),
            (datetime(2030, 1, 10, 12, 0, 0), False),   # exactly due
            (datetime(2030, 1, 10, 12, 0, 1), True),
        ]
        for now, overdue in cases:
            with self.subTest(now=now):
                self.now = now
                data = self.dashboard()
                ids = [r["rental_id"] for r in data["active_rentals"]]
                self.assertEqual(ids, [active])
                self.assertEqual(
                    data["active_rentals"][0]["is_overdue"], overdue
                )
                self.assertEqual(
                    data["summary"]["overdue_rentals"], int(overdue)
                )

    def test_overdue_rentals_listed_first(self):
        self.seed()
        later = self.add_rental(
            1, "active", "2030-01-09 10:00:00", "2030-01-12 10:00:00"
        )
        overdue = self.add_rental(
            2, "active", "2030-01-08 10:00:00", "2030-01-09 10:00:00"
        )
        ids = [r["rental_id"] for r in self.dashboard()["active_rentals"]]
        self.assertEqual(ids, [overdue, later])

    def test_returned_but_unsettled_rental_stays_active(self):
        self.seed()
        self.add_rental(
            1, "active", "2030-01-08 10:00:00", "2030-01-09 10:00:00",
            returned="2030-01-09 09:00:00",
        )
        data = self.dashboard()
        [rental] = data["active_rentals"]
        self.assertEqual(rental["returned_at"], "2030-01-09 09:00:00")
        self.assertTrue(rental["is_overdue"])
        self.assertNotIn(1, self.available_ids(data))

    def test_pickup_return_and_maintenance_update_dashboard(self):
        self.seed()
        self.assertEqual(self.available_ids(), [1, 2, 3])

        # Reserve vehicle 1: a reservation alone keeps it available.
        rental = self.client.post("/api/rentals", json={
            "customer_id": 1,
            "vehicle_id": 1,
            "pickup_at": "2030-01-10 10:00:00",
            "due_at": "2030-01-11 10:00:00",
        }).get_json()["rental"]
        rental_id = rental["rental_id"]
        self.assertEqual(self.available_ids(), [1, 2, 3])

        # Pickup moves it to active rentals.
        response = self.client.post(f"/api/rentals/{rental_id}/pickup")
        self.assertEqual(response.status_code, 200, response.get_json())
        data = self.dashboard()
        self.assertEqual(
            [r["rental_id"] for r in data["active_rentals"]], [rental_id]
        )
        self.assertEqual(self.available_ids(data), [2, 3])

        # Recording the return leaves it active until settled.
        self.now = datetime(2030, 1, 11, 9, 0, 0)
        response = self.client.post(
            f"/api/rentals/{rental_id}/return",
            json={"returned_at": "2030-01-11 09:00:00"},
        )
        self.assertEqual(response.status_code, 200, response.get_json())
        self.assertEqual(self.available_ids(), [2, 3])

        # Paying in full and completing makes it available again.
        response = self.client.post(
            f"/api/rentals/{rental_id}/payments",
            json={
                "amount_cents": 5000,
                "paid_at": "2030-01-11 09:00:00",
                "method": "card",
            },
        )
        self.assertEqual(response.status_code, 201, response.get_json())
        response = self.client.post(f"/api/rentals/{rental_id}/complete")
        self.assertEqual(response.status_code, 200, response.get_json())
        data = self.dashboard()
        self.assertEqual(data["active_rentals"], [])
        self.assertEqual(self.available_ids(data), [1, 2, 3])

        # Starting maintenance removes it; completing restores it.
        response = self.client.post("/api/maintenance", json={
            "vehicle_id": 2,
            "service_type": "Tire rotation",
            "started_at": "2030-01-11 09:00:00",
            "cost_cents": 3000,
        })
        self.assertEqual(response.status_code, 201, response.get_json())
        job_id = response.get_json()["maintenance"]["maintenance_id"]
        data = self.dashboard()
        self.assertEqual(self.available_ids(data), [1, 3])
        self.assertEqual(
            [m["maintenance_id"] for m in data["maintenance_vehicles"]],
            [job_id],
        )

        response = self.client.post(
            f"/api/maintenance/{job_id}/complete",
            json={"completed_at": "2030-01-11 09:00:00"},
        )
        self.assertEqual(response.status_code, 200, response.get_json())
        data = self.dashboard()
        self.assertEqual(data["maintenance_vehicles"], [])
        self.assertEqual(self.available_ids(data), [1, 2, 3])

    def test_available_counts_by_category(self):
        self.seed()
        self.write_script("""
            INSERT INTO vehicle_category (
                category_id, category_name, standard_daily_rate_cents
            ) VALUES (2, 'SUV', 7500), (3, 'Van', 9000);

            INSERT INTO vehicle (
                vehicle_id, category_id, vin, registration_no,
                make, model, model_year, odometer_km
            ) VALUES (4, 2, 'VIN4', 'REG4', 'Ford', 'Explorer', 2022, 0),
                     (5, 2, 'VIN5', 'REG5', 'Kia', 'Sorento', 2023, 0);

            INSERT INTO maintenance (
                vehicle_id, service_type, started_at, cost_cents
            ) VALUES (4, 'Brakes', '2030-01-10 09:00:00', 0);
        """)
        self.add_rental(
            1, "active", "2030-01-09 10:00:00", "2030-01-11 10:00:00"
        )

        data = self.dashboard()
        categories = data["available_by_category"]
        # Every category is listed in a fixed order, even with none free.
        self.assertEqual(
            [(c["category_name"], c["available_vehicles"], c["total_vehicles"])
             for c in categories],
            [("Compact", 2, 3), ("SUV", 1, 2), ("Van", 0, 0)],
        )
        self.assertEqual(
            sum(c["available_vehicles"] for c in categories),
            data["summary"]["available_vehicles"],
        )
        self.assertEqual(
            sum(c["total_vehicles"] for c in categories),
            data["summary"]["total_vehicles"],
        )

    def test_affected_reservations_counted_for_maintenance(self):
        self.seed()
        self.add_rental(
            1, "reserved", "2030-01-15 10:00:00", "2030-01-16 10:00:00"
        )
        self.add_rental(
            1, "cancelled", "2030-01-17 10:00:00", "2030-01-18 10:00:00"
        )
        self.write_script("""
            INSERT INTO maintenance (
                vehicle_id, service_type, started_at, cost_cents
            ) VALUES (1, 'Brakes', '2030-01-10 09:00:00', 0);
        """)
        [job] = self.dashboard()["maintenance_vehicles"]
        self.assertEqual(job["affected_reservation_count"], 1)

    def test_next_reservation_ignores_past_and_cancelled(self):
        self.seed()
        self.add_rental(
            1, "reserved", "2030-01-01 10:00:00", "2030-01-02 10:00:00"
        )
        self.add_rental(
            1, "cancelled", "2030-01-12 10:00:00", "2030-01-13 10:00:00"
        )
        self.add_rental(
            1, "reserved", "2030-01-20 10:00:00", "2030-01-21 10:00:00"
        )
        vehicle = next(
            v for v in self.dashboard()["available_vehicles"]
            if v["vehicle_id"] == 1
        )
        self.assertEqual(vehicle["next_reservation_at"], "2030-01-20 10:00:00")

    def test_database_error_returns_message(self):
        with patch(
            "features.dashboard.dashboard._active_rentals",
            side_effect=sqlite3.OperationalError("disk I/O error"),
        ):
            response = self.client.get("/api/dashboard")
        self.assertEqual(response.status_code, 500)
        self.assertIn("Unable to load dashboard", response.get_json()["error"])

        # The connection is usable again afterwards.
        self.assertEqual(
            self.client.get("/api/dashboard").status_code, 200
        )


if __name__ == "__main__":
    unittest.main()
