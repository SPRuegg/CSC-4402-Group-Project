import sqlite3

from flask import Blueprint, current_app, jsonify

from features.dashboard import dashboard


bp = Blueprint("dashboard", __name__, url_prefix="/api/dashboard")


@bp.errorhandler(sqlite3.DatabaseError)
def database_error(error):
    current_app.logger.exception("Dashboard database query failed")
    return jsonify(
        error="Unable to load dashboard information. Please try again."
    ), 500


@bp.get("")
def get_dashboard():
    return jsonify(dashboard=dashboard.get_dashboard())
