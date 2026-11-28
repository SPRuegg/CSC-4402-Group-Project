from datetime import datetime, timezone

from db import get_db


TIMESTAMP_FORMAT = "%Y-%m-%d %H:%M:%S"


def _utc_now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _active_rentals(connection, now):
    # Overdue is derived, not stored: an active rental is overdue only
    # once the current time is strictly after its due time.
    rows = connection.execute(
        """
        SELECT r.rental_id, r.pickup_at, r.due_at, r.returned_at,
               r.agreed_daily_rate_cents,
               c.customer_id, c.full_name AS customer_name, c.phone,
               v.vehicle_id, v.make, v.model, v.model_year,
               v.registration_no,
               r.due_at < ? AS is_overdue
        FROM rental AS r
        JOIN customer AS c ON c.customer_id = r.customer_id
        JOIN vehicle AS v ON v.vehicle_id = r.vehicle_id
        WHERE r.status = 'active'
        ORDER BY is_overdue DESC, r.due_at, r.rental_id
        """,
        (now,),
    ).fetchall()

    return [
        {**dict(row), "is_overdue": bool(row["is_overdue"])}
        for row in rows
    ]


def _available_vehicles(connection, now):
    # Available now: no active rental and no unfinished maintenance.
    rows = connection.execute(
        """
        SELECT v.vehicle_id, v.make, v.model, v.model_year,
               v.registration_no, v.odometer_km,
               c.category_name, c.standard_daily_rate_cents,
               (
                   SELECT MIN(r.pickup_at)
                   FROM rental AS r
                   WHERE r.vehicle_id = v.vehicle_id
                     AND r.status = 'reserved'
                     AND r.due_at > ?
               ) AS next_reservation_at
        FROM vehicle AS v
        JOIN vehicle_category AS c ON c.category_id = v.category_id
        WHERE NOT EXISTS (
                  SELECT 1 FROM rental AS r
                  WHERE r.vehicle_id = v.vehicle_id
                    AND r.status = 'active'
              )
          AND NOT EXISTS (
                  SELECT 1 FROM maintenance AS m
                  WHERE m.vehicle_id = v.vehicle_id
                    AND m.completed_at IS NULL
              )
        ORDER BY c.category_name, v.make, v.model, v.vehicle_id
        """,
        (now,),
    ).fetchall()
    return [dict(row) for row in rows]


def _categories(connection, available):
    # Every category is listed, even with no available vehicles, so its
    # chart color (assigned by category order) never shifts.
    rows = connection.execute(
        """
        SELECT c.category_id, c.category_name,
               COUNT(v.vehicle_id) AS total_vehicles
        FROM vehicle_category AS c
        LEFT JOIN vehicle AS v ON v.category_id = c.category_id
        GROUP BY c.category_id
        ORDER BY c.category_id
        """
    ).fetchall()

    counts = {}
    for vehicle in available:
        name = vehicle["category_name"]
        counts[name] = counts.get(name, 0) + 1

    return [
        {
            **dict(row),
            "available_vehicles": counts.get(row["category_name"], 0),
        }
        for row in rows
    ]


def _maintenance_vehicles(connection):
    rows = connection.execute(
        """
        SELECT m.maintenance_id, m.service_type, m.started_at,
               m.cost_cents,
               v.vehicle_id, v.make, v.model, v.model_year,
               v.registration_no,
               (
                   SELECT COUNT(*)
                   FROM rental AS r
                   WHERE r.vehicle_id = m.vehicle_id
                     AND r.status = 'reserved'
                     AND r.due_at > m.started_at
               ) AS affected_reservation_count
        FROM maintenance AS m
        JOIN vehicle AS v ON v.vehicle_id = m.vehicle_id
        WHERE m.completed_at IS NULL
        ORDER BY m.started_at, m.maintenance_id
        """
    ).fetchall()
    return [dict(row) for row in rows]


def get_dashboard():
    now = _utc_now().strftime(TIMESTAMP_FORMAT)
    connection = get_db()

    # Read every section from one snapshot so the counts agree.
    connection.execute("BEGIN")
    try:
        active = _active_rentals(connection, now)
        available = _available_vehicles(connection, now)
        categories = _categories(connection, available)
        in_maintenance = _maintenance_vehicles(connection)
        total_vehicles = connection.execute(
            "SELECT COUNT(*) FROM vehicle"
        ).fetchone()[0]
    finally:
        connection.rollback()

    return {
        "as_of": now,
        "summary": {
            "active_rentals": len(active),
            "overdue_rentals": sum(r["is_overdue"] for r in active),
            "available_vehicles": len(available),
            "vehicles_in_maintenance": len(in_maintenance),
            "total_vehicles": total_vehicles,
        },
        "active_rentals": active,
        "available_vehicles": available,
        "available_by_category": categories,
        "maintenance_vehicles": in_maintenance,
    }
