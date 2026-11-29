# CSC 4402 Group Project

RentalDesk is a local Flask and SQLite application for a single-location car
rental service. It includes customers, vehicle inventory, reservations and
pickup, payments and return settlement, maintenance, and a dashboard.

## Dependencies

- Python 3.10 or newer.
- On Linux, install your distribution's Python venv package if venv support is missing.

## Run the Flask application

Open a terminal in the project folder.

### Windows (PowerShell)

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python generate_data.py
python app.py
```

If PowerShell blocks activation, use the virtual environment directly:

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe generate_data.py
.\.venv\Scripts\python.exe app.py
```

### macOS and Linux

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python generate_data.py
python app.py
```

Open http://127.0.0.1:5000 in your browser. The application opens the dashboard. Keep the complete `static/`, `features/`, and `sql/` folders with the application.

Press Ctrl+C to stop the server. Run `deactivate` to leave an activated virtual environment. On later runs, activate the existing environment and run `python app.py`; creating the environment is only needed once.

### Sample database setup

`python generate_data.py` creates the schema and fictional sample records in `instance/car_rental.sqlite3`. Run it before starting Flask for the first time. If the database already exists, the generator preserves it and exits; continue with `python app.py` to use the existing data.

To intentionally reset the database, run:

```sh
python generate_data.py --overwrite
```

This replaces the existing database and its data.

Use `--db` to generate a database at another path:

```sh
python generate_data.py --db instance/practice.sqlite3
```

Flask must use the same path. Set `DATABASE_PATH` before running `python app.py`:

Windows (PowerShell):

```powershell
$env:DATABASE_PATH = "instance/practice.sqlite3"
python app.py
```

macOS and Linux:

```sh
DATABASE_PATH=instance/practice.sqlite3 python app.py
```

Starting Flask alone does not initialize the database schema.

All timestamps entered in the interface are **UTC**. The generator uses a fixed
reference time of November 21, 2026 at 12:00 UTC; the live application uses the
current UTC time. Consequently, dashboard overdue counts can differ from the
fixed-reference SQL sample results.

### Using the interface

- **Customers:** add or edit customer details. Deletion is permitted only when
  the customer has no rental history.
- **Inventory:** maintain categories, rates, and vehicles. Availability checks
  accept a requested rental period. Referenced records cannot be deleted.
- **Reservations:** select an existing customer and vehicle and enter pickup
  and due times. Edit or cancel reserved rentals. Pick up only between the
  agreed pickup and due times; availability is checked again at pickup.
- **Payments & Returns:** use the separate row actions to record a payment,
  record a return, or view a statement. Payments record money already received;
  they do not charge cards. Record the actual return time to calculate the final
  charge, pay any remaining balance, then complete the rental. Early return does
  not reduce the contracted charge; late time is rounded up in 24-hour periods.
- **Maintenance:** start service for a vehicle without an active rental or
  unfinished job. Review affected reservations, then complete service with its
  actual completion time and final cost. Maintenance history is retained.
- **Dashboard:** refresh to see active and overdue rentals, available vehicles,
  and unfinished maintenance. Expand a category to see its available vehicles.

The management pages provide search, expandable filters, and pagination.
Dashboard rental tables intentionally scroll within their frames. Navigation
stays visible during page scrolling, and the theme control persists your choice.

### Startup problems

If port 5000 is occupied (on macOS, AirPlay Receiver can use it), choose another
port without changing the code:

```sh
python -m flask --app app run --host 127.0.0.1 --port 5001
```

Then open http://127.0.0.1:5001. If data cannot load, check that the populated
database exists and `DATABASE_PATH` points to it. Keep the server running while
using the website; stop it with Ctrl+C.


## Running tests

From the repository root, with the project environment activated:

```bash
python -m unittest discover -v
```

Tests are grouped in `tests/`. To run a single module, use, for example,
`python -m unittest tests.test_inventory -v`. Tests create temporary databases.

## Repository layout

- `app.py`: Flask application setup and startup.
- `db.py`: shared SQLite connections and transactions.
- `features/`: backend code grouped by interface section. Each feature contains
  its routes and operations; Inventory includes categories and vehicles.
- `static/`: HTML pages, styles, JavaScript, and image assets.
- `tests/`: application tests, discovered from the repository root.
- `sql/`: database schema.
- `generate_data.py`: synthetic database generator.

Run the application from the repository root as before with `python app.py`.


## Performing test queries

`sql/test_queries.sql` contains exactly five SELECT queries: rental details,
active rentals with an overdue flag, charges/payments/balances, availability for
a requested period, and maintenance history with vehicle details and costs.
Amounts are integer cents. The runner opens the database read-only.

From the repository root, activate the environment and create a fresh database:

```sh
python generate_data.py --db instance/query-sample.sqlite3 --seed 7
python tests/test_queries.py --db instance/query-sample.sqlite3
```

The defaults use UTC reference time `2026-11-21 12:00:00` and requested period
`2026-11-21 12:00:00` through `2026-11-30 17:00:00`. To reproduce the included
`test_queries_sample_results.txt`, use the same seed and dependency versions,
and redirect the runner's output. The checked-in sample was generated with
Python 3.15 and Faker 40.63.0. To reproduce its fictional records exactly, install
that Faker version first (`python -m pip install Faker==40.63.0`), then generate
a fresh seed-7 database using the command above:

```sh
python tests/test_queries.py --db instance/query-sample.sqlite3 > test_queries_sample_results.txt
```

Use a new database path or explicitly pass `--overwrite` to the generator when
recreating an existing sample database. The runner also accepts
`--reference_time`, `--pickup_date`, and `--dropoff_date`, quoted as UTC timestamps.
For example:

```sh
python tests/test_queries.py --db instance/query-sample.sqlite3 --reference_time "2026-11-21 12:00:00" --pickup_date "2026-11-21 12:00:00" --dropoff_date "2026-11-30 17:00:00"
```

Before a return is recorded, query 3 reports the contracted-term quote. Once a
return is recorded, it uses the later of the due time and return time, even
while the rental awaits settlement. Query 4 follows the application's booking
rules: adjacent intervals do not overlap, active rentals use their due time or
a recorded later return, and unfinished maintenance blocks availability.
Availability must still be rechecked at pickup.
