"""Run the five read-only SQL queries; see README.md for usage."""

import argparse
from contextlib import closing
from pathlib import Path
import sqlite3
import sys


ROOT = Path(__file__).resolve().parents[1]


def read_queries():
    queries = []
    statement = ""
    for character in (ROOT / "sql" / "test_queries.sql").read_text(encoding="utf-8"):
        statement += character
        if character == ";" and sqlite3.complete_statement(statement):
            queries.append(statement)
            statement = ""
    if statement.strip() or len(queries) != 5:
        raise ValueError("Expected exactly five complete SQL queries.")
    return queries


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", default="instance/car_rental.sqlite3")
    parser.add_argument("--reference_time", default="2026-11-21 12:00:00")
    parser.add_argument("--pickup_date", default="2026-11-21 12:00:00")
    parser.add_argument("--dropoff_date", default="2026-11-30 17:00:00")
    args = parser.parse_args(argv)
    database = Path(args.db)
    if not database.is_absolute():
        database = ROOT / database
    parameters = {
        "REFERENCE_TIME": args.reference_time,
        "PICKUP_DATE": args.pickup_date,
        "DROPOFF_DATE": args.dropoff_date,
    }
    try:
        # Read-only mode also prevents accidentally creating a missing database.
        with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)) as connection:
            connection.execute("PRAGMA query_only = ON")
            for number, statement in enumerate(read_queries(), 1):
                cursor = connection.execute(statement, parameters)
                rows = cursor.fetchall()
                print(f"\nQUERY {number}\n" + "=" * 100)
                print(" | ".join(column[0] for column in cursor.description))
                print("-" * 100)
                for row in rows:
                    print(" | ".join(str(value) for value in row))
                print(f"\nTotal rows returned: {len(rows)}")
    except (sqlite3.Error, OSError, ValueError) as error:
        print(f"Query execution failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
