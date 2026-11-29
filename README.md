# CSC 4402 Group Project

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

Open http://127.0.0.1:5000 in your browser. The interface requires `static/index.html` and its assets to be present on the current branch.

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
and redirect the runner's output:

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
