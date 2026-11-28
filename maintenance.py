from datetime import datetime, timezone

from db import get_db, transaction


MAX_SAFE_INTEGER = 9007199254740991
TIMESTAMP_FORMAT = "%Y-%m-%d %H:%M:%S"
MAX_DESCRIPTION_LENGTH = 200

START_FIELDS = {"vehicle_id", "service_type", "started_at", "cost_cents"}
COMPLETE_FIELDS = {"completed_at", "cost_cents"}

MAINTENANCE_SELECT = """
    SELECT m.*, v.make, v.model, v.model_year, v.registration_no
    FROM maintenance AS m
    JOIN vehicle AS v ON v.vehicle_id = m.vehicle_id
"""


class MaintenanceValidationError(ValueError):
    pass


class MaintenanceNotFoundError(LookupError):
    pass


def _utc_now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _positive_integer(value, label):
    if type(value) is not int or not 1 <= value <= MAX_SAFE_INTEGER:
        raise MaintenanceValidationError(
            f"{label} must be a positive integer "
            "within the supported range."
        )
    return value


def _cost(value):
    if type(value) is not int or not 0 <= value <= MAX_SAFE_INTEGER:
        raise MaintenanceValidationError(
            "Cost must be a nonnegative whole number of cents "
            "within the supported range."
        )
    return value


def _timestamp(value, label):
    if not isinstance(value, str):
        raise MaintenanceValidationError(
            f"{label} must use YYYY-MM-DD HH:MM:SS in UTC."
        )

    try:
        parsed = datetime.strptime(value, TIMESTAMP_FORMAT)
    except ValueError:
        raise MaintenanceValidationError(
            f"{label} must be a valid UTC date and time "
            "using YYYY-MM-DD HH:MM:SS."
        ) from None

    if parsed.strftime(TIMESTAMP_FORMAT) != value:
        raise MaintenanceValidationError(
            f"{label} must use YYYY-MM-DD HH:MM:SS."
        )

    if parsed > _utc_now():
        raise MaintenanceValidationError(
            f"{label} cannot be in the future."
        )

    return parsed


def _description(value):
    if not isinstance(value, str) or not value.strip():
        raise MaintenanceValidationError(
            "Service description is required."
        )

    if "\x00" in value:
        raise MaintenanceValidationError(
            "Service description contains an invalid character."
        )

    value = value.strip()

    if len(value) > MAX_DESCRIPTION_LENGTH:
        raise MaintenanceValidationError(
            "Service description must be at most "
            f"{MAX_DESCRIPTION_LENGTH} characters."
        )

    return value


def _require_fields(data, allowed, required, label):
    if not isinstance(data, dict):
        raise MaintenanceValidationError(f"{label} must be an object.")

    unexpected = set(data) - allowed
    if unexpected:
        raise MaintenanceValidationError(
            f"Unsupported {label.lower()} fields: "
            + ", ".join(sorted(unexpected))
        )

    missing = required - set(data)
    if missing:
        raise MaintenanceValidationError(
            f"Missing {label.lower()} fields: "
            + ", ".join(sorted(missing))
        )


def _affected_reservations(connection, record):
    """Reserved rentals that unfinished maintenance may disrupt."""
    if record["completed_at"] is not None:
        return []

    rows = connection.execute(
        """
        SELECT r.rental_id, r.pickup_at, r.due_at,
               c.full_name AS customer_name
        FROM rental AS r
        JOIN customer AS c ON c.customer_id = r.customer_id
        WHERE r.vehicle_id = ?
          AND r.status = 'reserved'
          AND r.due_at > ?
        ORDER BY r.pickup_at, r.rental_id
        """,
        (record["vehicle_id"], record["started_at"]),
    ).fetchall()

    return [dict(row) for row in rows]


def _with_affected(connection, row):
    record = dict(row)
    record["affected_reservations"] = _affected_reservations(
        connection, record
    )
    return record


def list_maintenance():
    connection = get_db()
    rows = connection.execute(
        MAINTENANCE_SELECT
        + """
        ORDER BY m.completed_at IS NOT NULL,
                 m.started_at DESC, m.maintenance_id DESC
        """
    ).fetchall()
    return [_with_affected(connection, row) for row in rows]


def get_maintenance(maintenance_id):
    connection = get_db()
    row = connection.execute(
        MAINTENANCE_SELECT + " WHERE m.maintenance_id = ?",
        (maintenance_id,),
    ).fetchone()

    if row is None:
        raise MaintenanceNotFoundError("Maintenance record not found.")

    return _with_affected(connection, row)


def _check_vehicle_free(connection, vehicle_id, started_at):
    vehicle = connection.execute(
        "SELECT 1 FROM vehicle WHERE vehicle_id = ?",
        (vehicle_id,),
    ).fetchone()

    if vehicle is None:
        raise MaintenanceValidationError("Select an existing vehicle.")

    active = connection.execute(
        """
        SELECT rental_id FROM rental
        WHERE vehicle_id = ? AND status = 'active'
        LIMIT 1
        """,
        (vehicle_id,),
    ).fetchone()

    if active is not None:
        raise MaintenanceValidationError(
            f"This vehicle is actively rented (rental #{active['rental_id']}). "
            "Maintenance can start after the vehicle is returned "
            "and the rental is completed."
        )

    unfinished = connection.execute(
        """
        SELECT maintenance_id FROM maintenance
        WHERE vehicle_id = ? AND completed_at IS NULL
        LIMIT 1
        """,
        (vehicle_id,),
    ).fetchone()

    if unfinished is not None:
        raise MaintenanceValidationError(
            "This vehicle already has unfinished maintenance "
            f"(record #{unfinished['maintenance_id']}). "
            "Complete it before starting another job."
        )

    # Until it is completed, a new job occupies the vehicle from its
    # start onward, so check that whole open-ended interval.
    _check_interval(connection, vehicle_id, started_at, None)


def _check_interval(
    connection, vehicle_id, start, end, exclude_maintenance_id=None
):
    """Reject a maintenance interval that overlaps rental or maintenance use.

    The interval is [start, end), with end None meaning still unfinished.
    Intervals that only touch at a boundary do not overlap.
    """
    period = (
        f"{start} to {end}" if end is not None
        else f"starting {start} (unfinished)"
    )

    # Picked-up rentals occupy the vehicle from pickup until return;
    # an active rental without a return occupies it indefinitely.
    rental = connection.execute(
        """
        SELECT rental_id, pickup_at, returned_at
        FROM rental
        WHERE vehicle_id = ?
          AND status IN ('active', 'completed')
          AND (? IS NULL OR pickup_at < ?)
          AND (returned_at IS NULL OR returned_at > ?)
        ORDER BY pickup_at, rental_id
        LIMIT 1
        """,
        (vehicle_id, end, end, start),
    ).fetchone()

    if rental is not None:
        rental_end = rental["returned_at"] or "not yet returned"
        raise MaintenanceValidationError(
            f"Maintenance {period} overlaps rental #{rental['rental_id']} "
            f"({rental['pickup_at']} to {rental_end}). "
            "Maintenance must start at or after the vehicle's return "
            "and finish at or before its next pickup."
        )

    job = connection.execute(
        """
        SELECT maintenance_id, started_at, completed_at
        FROM maintenance
        WHERE vehicle_id = ?
          AND (? IS NULL OR maintenance_id != ?)
          AND (? IS NULL OR started_at < ?)
          AND (completed_at IS NULL OR completed_at > ?)
        ORDER BY started_at, maintenance_id
        LIMIT 1
        """,
        (
            vehicle_id,
            exclude_maintenance_id, exclude_maintenance_id,
            end, end,
            start,
        ),
    ).fetchone()

    if job is not None:
        job_end = job["completed_at"] or "unfinished"
        raise MaintenanceValidationError(
            f"Maintenance {period} overlaps maintenance record "
            f"#{job['maintenance_id']} ({job['started_at']} to {job_end})."
        )


def start_maintenance(data):
    _require_fields(
        data, START_FIELDS, START_FIELDS, "Maintenance details"
    )

    values = {
        "vehicle_id": _positive_integer(data["vehicle_id"], "Vehicle ID"),
        "service_type": _description(data["service_type"]),
        "started_at": data["started_at"],
        "cost_cents": _cost(data["cost_cents"]),
    }
    _timestamp(values["started_at"], "Start time")

    with transaction() as connection:
        _check_vehicle_free(
            connection, values["vehicle_id"], values["started_at"]
        )

        cursor = connection.execute(
            """
            INSERT INTO maintenance (
                vehicle_id, service_type, started_at, cost_cents
            )
            VALUES (?, ?, ?, ?)
            """,
            (
                values["vehicle_id"],
                values["service_type"],
                values["started_at"],
                values["cost_cents"],
            ),
        )
        maintenance_id = cursor.lastrowid

    return get_maintenance(maintenance_id)


def complete_maintenance(maintenance_id, data):
    _require_fields(
        data, COMPLETE_FIELDS, {"completed_at"}, "Completion details"
    )

    completed = _timestamp(data["completed_at"], "Completion time")
    has_cost = "cost_cents" in data
    cost = _cost(data["cost_cents"]) if has_cost else None

    with transaction() as connection:
        record = get_maintenance(maintenance_id)

        if record["completed_at"] is not None:
            raise MaintenanceValidationError(
                "This maintenance record is already completed."
            )

        started = datetime.strptime(
            record["started_at"], TIMESTAMP_FORMAT
        )

        if completed < started:
            raise MaintenanceValidationError(
                "Completion time cannot be before the start time."
            )

        # Recheck the now-closed interval inside this transaction.
        _check_interval(
            connection,
            record["vehicle_id"],
            record["started_at"],
            data["completed_at"],
            exclude_maintenance_id=maintenance_id,
        )

        if not has_cost:
            cost = record["cost_cents"]

        connection.execute(
            """
            UPDATE maintenance
            SET completed_at = ?, cost_cents = ?
            WHERE maintenance_id = ?
            """,
            (data["completed_at"], cost, maintenance_id),
        )

    return get_maintenance(maintenance_id)
