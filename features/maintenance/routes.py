import sqlite3

from flask import Blueprint, current_app, jsonify, request
from werkzeug.exceptions import (
    BadRequest,
    RequestEntityTooLarge,
    UnsupportedMediaType,
)

from features.maintenance import maintenance


bp = Blueprint("maintenance", __name__, url_prefix="/api/maintenance")


@bp.before_request
def limit_request_size():
    request.max_content_length = 64 * 1024


@bp.errorhandler(maintenance.MaintenanceValidationError)
def invalid_maintenance(error):
    return jsonify(error=str(error)), 400


@bp.errorhandler(maintenance.MaintenanceNotFoundError)
def missing_maintenance(error):
    return jsonify(error=str(error)), 404


@bp.errorhandler(BadRequest)
def invalid_json(error):
    return jsonify(error="Request body must contain valid JSON."), 400


@bp.errorhandler(UnsupportedMediaType)
def unsupported_content_type(error):
    return jsonify(
        error="Send maintenance details as application/json."
    ), 415


@bp.errorhandler(RequestEntityTooLarge)
def oversized_request(error):
    return jsonify(
        error="Maintenance details exceed the request size limit."
    ), 413


@bp.errorhandler(sqlite3.DatabaseError)
def database_error(error):
    current_app.logger.exception("Maintenance database operation failed")
    return jsonify(
        error="Unable to save or load maintenance records. Please try again."
    ), 500


def _affected_note(record):
    count = len(record["affected_reservations"])
    if not count:
        return ""
    return (
        f" {count} reservation{'s' if count != 1 else ''} for this vehicle "
        "may be affected. Review them on the Reservations page."
    )


@bp.get("")
def list_maintenance():
    return jsonify(maintenance=maintenance.list_maintenance())


@bp.get("/<int:maintenance_id>")
def get_maintenance(maintenance_id):
    return jsonify(
        maintenance=maintenance.get_maintenance(maintenance_id)
    )


@bp.post("")
def start_maintenance():
    record = maintenance.start_maintenance(request.get_json())
    response = jsonify(
        maintenance=record,
        message="Maintenance started." + _affected_note(record),
    )
    response.status_code = 201
    response.headers["Location"] = (
        f"/api/maintenance/{record['maintenance_id']}"
    )
    return response


@bp.post("/<int:maintenance_id>/complete")
def complete_maintenance(maintenance_id):
    record = maintenance.complete_maintenance(
        maintenance_id, request.get_json()
    )
    return jsonify(
        maintenance=record,
        message="Maintenance completed. The vehicle can be picked up again.",
    )
