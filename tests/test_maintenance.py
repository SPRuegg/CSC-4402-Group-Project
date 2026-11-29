import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from app import create_app
from db import get_db


NOW = datetime(2030, 1, 10, 12, 0, 0)


class MaintenanceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)

        self.app = create_app({
            "TESTING": True,
            "DATABASE": str(Path(self.temp.name) / "test.sqlite3"),
        })
        self.client = self.app.test_client()

        with self.app.app_context():
            connection = get_db()
            schema = Path(__file__).resolve().parents[1] / "sql" / "schema.sql"
            connection.executescript(schema.read_text(encoding="utf-8"))
            connection.executescript("""
                INSERT INTO customer (
                    customer_id, full_name, email,
                    phone, driver_license_no
                ) VALUES (1, 'Test Customer', 'test@example.com',
                          '555', 'LICENSE1');

                INSERT INTO vehicle_category (
                    category_id, category_name, standard_daily_rate_cents
                ) VALUES (1, 'Test Category', 5000);

                INSERT INTO vehicle (
                    vehicle_id, category_id, vin, registration_no,
                    make, model, model_year, odometer_km
                ) VALUES (1, 1, 'VIN1', 'REG1',
                          'Honda', 'Accord', 2020, 1000),
                         (2, 1, 'VIN2', 'REG2',
                          'Toyota', 'Camry', 2021, 500);
            """)

        self.details = {
            "vehicle_id": 1,
            "service_type": "Oil change",
            "started_at": "2030-01-10 09:00:00",
            "cost_cents": 4500,
        }

        clock = patch("features.maintenance.maintenance._utc_now", return_value=NOW)
        clock.start()
        self.addCleanup(clock.stop)

    def write(self, sql, parameters=()):
        with self.app.app_context():
            connection = get_db()
            connection.execute(sql, parameters)
            connection.commit()

    def count(self):
        with self.app.app_context():
            return get_db().execute(
                "SELECT COUNT(*) FROM maintenance"
            ).fetchone()[0]

    def start(self, **changes):
        return self.client.post(
            "/api/maintenance", json={**self.details, **changes}
        )

    def started(self, **changes):
        response = self.start(**changes)
        self.assertEqual(response.status_code, 201, response.get_json())
        return response.get_json()["maintenance"]

    def complete(self, maintenance_id, **data):
        return self.client.post(
            f"/api/maintenance/{maintenance_id}/complete", json=data
        )

    def add_rental(self, status, pickup, due, returned=None):
        self.write(
            """
            INSERT INTO rental (
                customer_id, vehicle_id, pickup_at, due_at, returned_at,
                agreed_daily_rate_cents, status
            ) VALUES (1, 1, ?, ?, ?, 5000, ?)
            """,
            (pickup, due, returned, status),
        )
        with self.app.app_context():
            return get_db().execute(
                "SELECT MAX(rental_id) FROM rental"
            ).fetchone()[0]

    def test_start_and_complete_persist(self):
        record = self.started()
        self.assertIsNone(record["completed_at"])
        self.assertEqual(record["service_type"], "Oil change")
        self.assertEqual(record["registration_no"], "REG1")

        response = self.complete(
            record["maintenance_id"],
            completed_at="2030-01-10 11:00:00",
            cost_cents=5200,
        )
        self.assertEqual(response.status_code, 200, response.get_json())

        listed = self.client.get("/api/maintenance").get_json()
        saved = listed["maintenance"][0]
        self.assertEqual(saved["completed_at"], "2030-01-10 11:00:00")
        self.assertEqual(saved["cost_cents"], 5200)

    def test_completion_keeps_cost_when_omitted(self):
        record = self.started()
        response = self.complete(
            record["maintenance_id"], completed_at="2030-01-10 10:00:00"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.get_json()["maintenance"]["cost_cents"], 4500
        )

    def test_invalid_start_details_rejected(self):
        cases = {
            "missing vehicle": {"vehicle_id": 99},
            "zero vehicle": {"vehicle_id": 0},
            "text vehicle": {"vehicle_id": "1"},
            "blank description": {"service_type": "   "},
            "non-text description": {"service_type": 5},
            "long description": {"service_type": "x" * 201},
            "bad timestamp": {"started_at": "2030-02-30 09:00:00"},
            "wrong format": {"started_at": "2030-01-10T09:00:00"},
            "future start": {"started_at": "2030-01-10 12:00:01"},
            "negative cost": {"cost_cents": -1},
            "fractional cost": {"cost_cents": 10.5},
            "boolean cost": {"cost_cents": True},
            "text cost": {"cost_cents": "100"},
        }

        for name, changes in cases.items():
            with self.subTest(name):
                response = self.start(**changes)
                self.assertEqual(response.status_code, 400)
                self.assertIn("error", response.get_json())

        self.assertEqual(self.count(), 0)

    def test_zero_cost_allowed(self):
        self.assertEqual(self.started(cost_cents=0)["cost_cents"], 0)

    def test_missing_and_unexpected_fields_rejected(self):
        details = dict(self.details)
        del details["cost_cents"]
        self.assertEqual(
            self.client.post("/api/maintenance", json=details).status_code,
            400,
        )
        self.assertEqual(self.start(completed_at=None).status_code, 400)
        self.assertEqual(
            self.client.post("/api/maintenance", json=[1]).status_code, 400
        )
        self.assertEqual(self.count(), 0)

    def test_completion_before_start_rejected(self):
        record = self.started()
        response = self.complete(
            record["maintenance_id"], completed_at="2030-01-10 08:59:59"
        )
        self.assertEqual(response.status_code, 400)

        for bad in ("2030-13-01 00:00:00", "2030-01-10 12:30:00", None):
            with self.subTest(bad):
                response = self.complete(
                    record["maintenance_id"], completed_at=bad
                )
                self.assertEqual(response.status_code, 400)

        response = self.complete(
            record["maintenance_id"],
            completed_at="2030-01-10 10:00:00",
            cost_cents=-5,
        )
        self.assertEqual(response.status_code, 400)

        saved = self.client.get(
            f"/api/maintenance/{record['maintenance_id']}"
        ).get_json()["maintenance"]
        self.assertIsNone(saved["completed_at"])
        self.assertEqual(saved["cost_cents"], 4500)

    def test_completion_equal_to_start_allowed(self):
        record = self.started()
        response = self.complete(
            record["maintenance_id"], completed_at=record["started_at"]
        )
        self.assertEqual(response.status_code, 200)

    def test_cannot_complete_twice_or_missing(self):
        record = self.started()
        done = {"completed_at": "2030-01-10 10:00:00"}
        self.assertEqual(
            self.complete(record["maintenance_id"], **done).status_code, 200
        )
        self.assertEqual(
            self.complete(record["maintenance_id"], **done).status_code, 400
        )
        self.assertEqual(self.complete(999, **done).status_code, 404)

    def test_active_rental_prevents_start(self):
        rental_id = self.add_rental(
            "active", "2030-01-09 10:00:00", "2030-01-12 10:00:00"
        )
        response = self.start()
        self.assertEqual(response.status_code, 400)
        self.assertIn(f"#{rental_id}", response.get_json()["error"])
        self.assertEqual(self.count(), 0)

        # Other vehicles are unaffected.
        self.started(vehicle_id=2)

    def test_start_cannot_fall_inside_completed_rental(self):
        self.add_rental(
            "completed", "2030-01-08 10:00:00", "2030-01-09 10:00:00",
            returned="2030-01-09 12:00:00",
        )
        self.assertEqual(
            self.start(started_at="2030-01-09 11:00:00").status_code, 400
        )
        self.started(started_at="2030-01-09 12:00:00")

    def open_job(self, started_at):
        """Insert an unfinished job directly, bypassing start validation."""
        self.write(
            """
            INSERT INTO maintenance (
                vehicle_id, service_type, started_at, cost_cents
            ) VALUES (1, 'Inspection', ?, 0)
            """,
            (started_at,),
        )
        with self.app.app_context():
            return get_db().execute(
                "SELECT MAX(maintenance_id) FROM maintenance"
            ).fetchone()[0]

    def snapshot(self):
        with self.app.app_context():
            return [
                tuple(row) for row in get_db().execute(
                    "SELECT * FROM maintenance ORDER BY maintenance_id"
                )
            ]

    def test_backdated_start_before_completed_rental_rejected(self):
        # Reported case: a job from Jan 7 would cover a Jan 8-9 rental.
        self.add_rental(
            "completed", "2030-01-08 10:00:00", "2030-01-09 10:00:00",
            returned="2030-01-09 10:00:00",
        )
        for started_at in (
            "2030-01-07 10:00:00",   # before the rental
            "2030-01-08 10:00:00",   # exactly at pickup
            "2030-01-09 09:59:59",   # one second before return
        ):
            with self.subTest(started_at):
                response = self.start(started_at=started_at)
                self.assertEqual(response.status_code, 400)
                self.assertIn("rental #", response.get_json()["error"])
        self.assertEqual(self.count(), 0)

        # Starting exactly at the return touches, but does not overlap.
        self.started(started_at="2030-01-09 10:00:00")

    def test_backdated_start_before_completed_maintenance_rejected(self):
        old = self.started(started_at="2030-01-08 10:00:00")
        self.complete(
            old["maintenance_id"], completed_at="2030-01-09 10:00:00"
        )
        before = self.snapshot()

        response = self.start(started_at="2030-01-07 10:00:00")
        self.assertEqual(response.status_code, 400)
        self.assertIn(
            f"record #{old['maintenance_id']}", response.get_json()["error"]
        )
        self.assertEqual(self.snapshot(), before)

        self.started(started_at="2030-01-09 10:00:00")

    def test_completion_interval_cannot_cover_rental(self):
        job_id = self.open_job("2030-01-07 10:00:00")
        self.add_rental(
            "completed", "2030-01-08 10:00:00", "2030-01-09 10:00:00",
            returned="2030-01-09 10:00:00",
        )
        before = self.snapshot()

        for completed_at in ("2030-01-10 10:00:00", "2030-01-08 10:00:01"):
            with self.subTest(completed_at):
                response = self.complete(
                    job_id, completed_at=completed_at, cost_cents=999
                )
                self.assertEqual(response.status_code, 400)
                self.assertIn("rental #", response.get_json()["error"])
                self.assertEqual(self.snapshot(), before)

        # Finishing exactly at the next pickup is adjacent, not overlapping.
        response = self.complete(job_id, completed_at="2030-01-08 10:00:00")
        self.assertEqual(response.status_code, 200, response.get_json())

    def test_completion_interval_cannot_cover_active_rental(self):
        job_id = self.open_job("2030-01-07 10:00:00")
        self.add_rental(
            "active", "2030-01-08 10:00:00", "2030-01-12 10:00:00"
        )
        response = self.complete(job_id, completed_at="2030-01-09 10:00:00")
        self.assertEqual(response.status_code, 400)
        self.assertIsNone(
            self.client.get(f"/api/maintenance/{job_id}")
            .get_json()["maintenance"]["completed_at"]
        )

    def test_completion_interval_cannot_cover_other_maintenance(self):
        self.write("""
            INSERT INTO maintenance (
                vehicle_id, service_type, started_at, completed_at, cost_cents
            ) VALUES (1, 'Detailing', '2030-01-08 10:00:00',
                      '2030-01-09 10:00:00', 0)
        """)
        job_id = self.open_job("2030-01-07 10:00:00")
        before = self.snapshot()

        response = self.complete(job_id, completed_at="2030-01-10 10:00:00")
        self.assertEqual(response.status_code, 400)
        self.assertIn("maintenance record #", response.get_json()["error"])
        self.assertEqual(self.snapshot(), before)

        response = self.complete(job_id, completed_at="2030-01-08 10:00:00")
        self.assertEqual(response.status_code, 200, response.get_json())

    def test_other_vehicles_and_reservations_do_not_conflict(self):
        self.write("""
            INSERT INTO rental (
                customer_id, vehicle_id, pickup_at, due_at, returned_at,
                agreed_daily_rate_cents, status
            ) VALUES (1, 2, '2030-01-08 10:00:00', '2030-01-09 10:00:00',
                      '2030-01-09 10:00:00', 5000, 'completed')
        """)
        self.add_rental(
            "reserved", "2030-01-08 10:00:00", "2030-01-09 10:00:00"
        )
        self.add_rental(
            "cancelled", "2030-01-08 10:00:00", "2030-01-09 10:00:00"
        )
        record = self.started(started_at="2030-01-07 10:00:00")
        response = self.complete(
            record["maintenance_id"], completed_at="2030-01-10 10:00:00"
        )
        self.assertEqual(response.status_code, 200, response.get_json())

    def test_second_unfinished_job_rejected(self):
        first = self.started()
        response = self.start(started_at="2030-01-10 10:00:00")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.count(), 1)

        self.complete(
            first["maintenance_id"], completed_at="2030-01-10 10:00:00"
        )
        self.started(started_at="2030-01-10 10:30:00")
        self.assertEqual(self.count(), 2)

    def test_start_cannot_overlap_completed_maintenance(self):
        first = self.started()
        self.complete(
            first["maintenance_id"], completed_at="2030-01-10 11:00:00"
        )
        self.assertEqual(
            self.start(started_at="2030-01-10 10:00:00").status_code, 400
        )

    def test_unfinished_maintenance_blocks_pickup(self):
        rental = self.client.post("/api/rentals", json={
            "customer_id": 1,
            "vehicle_id": 1,
            "pickup_at": "2030-01-10 10:00:00",
            "due_at": "2030-01-12 10:00:00",
        }).get_json()["rental"]

        record = self.started()

        with patch("features.reservations.rentals._utc_now", return_value=NOW):
            response = self.client.post(
                f"/api/rentals/{rental['rental_id']}/pickup"
            )
        self.assertEqual(response.status_code, 400)
        self.assertIn("maintenance", response.get_json()["error"])

        self.complete(
            record["maintenance_id"], completed_at="2030-01-10 11:30:00"
        )

        with patch("features.reservations.rentals._utc_now", return_value=NOW):
            response = self.client.post(
                f"/api/rentals/{rental['rental_id']}/pickup"
            )
        self.assertEqual(response.status_code, 200, response.get_json())
        self.assertEqual(response.get_json()["rental"]["status"], "active")

    def test_affected_reservations_listed(self):
        future = self.add_rental(
            "reserved", "2030-01-15 10:00:00", "2030-01-16 10:00:00"
        )
        self.add_rental(
            "cancelled", "2030-01-17 10:00:00", "2030-01-18 10:00:00"
        )
        self.add_rental(
            "completed", "2030-01-01 10:00:00", "2030-01-02 10:00:00",
            returned="2030-01-02 10:00:00",
        )

        response = self.start()
        body = response.get_json()
        affected = body["maintenance"]["affected_reservations"]
        self.assertEqual([r["rental_id"] for r in affected], [future])
        self.assertEqual(affected[0]["customer_name"], "Test Customer")
        self.assertIn("1 reservation", body["message"])

        completed = self.complete(
            body["maintenance"]["maintenance_id"],
            completed_at="2030-01-10 11:00:00",
        ).get_json()["maintenance"]
        self.assertEqual(completed["affected_reservations"], [])

    def test_history_cannot_be_deleted_or_edited(self):
        record = self.started()
        path = f"/api/maintenance/{record['maintenance_id']}"
        self.assertEqual(self.client.delete(path).status_code, 405)
        self.assertEqual(
            self.client.put(path, json=self.details).status_code, 405
        )
        self.assertEqual(self.count(), 1)

        # Vehicles with maintenance history stay protected too.
        self.assertEqual(
            self.client.delete("/api/vehicles/1").status_code, 400
        )

    def test_failed_insert_rolls_back(self):
        with patch(
            "features.maintenance.maintenance._check_vehicle_free",
            side_effect=RuntimeError("boom"),
        ):
            with self.assertRaises(RuntimeError):
                self.start()
        self.assertEqual(self.count(), 0)
        self.started()

    def test_list_orders_unfinished_first(self):
        old = self.started(vehicle_id=2, started_at="2030-01-01 09:00:00")
        self.complete(
            old["maintenance_id"], completed_at="2030-01-02 09:00:00"
        )
        open_job = self.started()

        listed = self.client.get("/api/maintenance").get_json()
        ids = [r["maintenance_id"] for r in listed["maintenance"]]
        self.assertEqual(
            ids, [open_job["maintenance_id"], old["maintenance_id"]]
        )

    def test_empty_list(self):
        response = self.client.get("/api/maintenance")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["maintenance"], [])


if __name__ == "__main__":
    unittest.main()
