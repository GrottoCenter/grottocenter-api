"""Grottocenter health endpoint for Superset: GET /gc/health.

Superset's own `/health` only says that Flask is up. This one reports the
databases Superset needs and the build that is running, in the same shape as
the API's `GET /api/v1/health` (see docs/health-monitoring.md):

- `metadataDatabase` (SQLALCHEMY_DATABASE_URI): every page and login needs it.
  Unreachable → `unhealthy`, 503.
- `dataDatabase` (the Superset database named GC_HEALTH_DATA_DATABASE, behind
  the dashboards): unreachable → `degraded`, 200. A restart does not fix it,
  and App Service only reacts to non-2xx.

`/health` stays as it is: App Service probes it and restarts the container
after repeated failures, which a database outage must not cause.

The endpoint is public, so the body carries generic messages only; the
underlying errors go to the logs.
"""

import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeoutError
from datetime import datetime, timezone

from flask import Blueprint, current_app, jsonify

logger = logging.getLogger(__name__)

# Bounds the whole probe: both checks run in parallel and share this budget.
HEALTH_CHECK_TIMEOUT_SECONDS = 5

# Written by the Dockerfile from the GIT_SHA build arg.
VERSION_FILE = "/app/superset/static/assets/version.txt"

DATA_DATABASE_NAME = os.environ.get(
    "GC_HEALTH_DATA_DATABASE", "Grottocenter_PostgreSQL"
)

HEALTHY = "healthy"
DEGRADED = "degraded"
UNHEALTHY = "unhealthy"

gc_health_blueprint = Blueprint("gc_health", __name__)


class DataDatabaseNotFound(Exception):
    """The Superset database named DATA_DATABASE_NAME does not exist."""


def check_metadata_database():
    """Run `SELECT 1` on Superset's metadata database."""
    # Imported here: superset_config.py imports this module before the app
    # exists, and superset.extensions needs it.
    from sqlalchemy import text
    from superset.extensions import db

    with db.engine.connect() as connection:
        connection.execute(text("SELECT 1"))


def check_data_database():
    """Run `SELECT 1` on the database the dashboards read."""
    from sqlalchemy import text
    from superset.extensions import db
    from superset.models.core import Database

    database = (
        db.session.query(Database)
        .filter_by(database_name=DATA_DATABASE_NAME)
        .one_or_none()
    )
    if database is None:
        raise DataDatabaseNotFound(DATA_DATABASE_NAME)
    with database.get_sqla_engine() as engine, engine.connect() as connection:
        connection.execute(text("SELECT 1"))


def read_build_version(path=VERSION_FILE):
    try:
        with open(path, encoding="utf-8") as version_file:
            return version_file.read().strip() or "unknown"
    except OSError:
        logger.warning("Health check: cannot read build version from %s", path)
        return "unknown"


def _run_in_app_context(app, check):
    with app.app_context():
        check()


def _check_result(name, future, deadline, monotonic):
    """Wait for one check until the shared deadline; return its service entry."""
    label = {
        "metadataDatabase": "Metadata database",
        "dataDatabase": "Data database",
    }[name]
    try:
        future.result(timeout=max(deadline - monotonic(), 0))
        return {"status": HEALTHY, "message": f"{label} connection successful"}
    except FuturesTimeoutError:
        logger.error("Health check: %s timed out", name)
        return {"status": UNHEALTHY, "message": f"{label} check timed out"}
    except DataDatabaseNotFound:
        logger.error(
            "Health check: no Superset database named %r "
            "(set GC_HEALTH_DATA_DATABASE)",
            DATA_DATABASE_NAME,
        )
        return {"status": UNHEALTHY, "message": f"{label} not configured"}
    except Exception:  # pylint: disable=broad-except
        logger.exception("Health check: %s failed", name)
        return {"status": UNHEALTHY, "message": f"{label} connection failed"}


def build_health(
    app,
    checks=None,
    timeout_seconds=HEALTH_CHECK_TIMEOUT_SECONDS,
    version_reader=None,
    now=None,
    monotonic=None,
):
    """Run the checks in parallel and return (body, HTTP status)."""
    checks = checks or {
        "metadataDatabase": check_metadata_database,
        "dataDatabase": check_data_database,
    }
    version_reader = version_reader or read_build_version
    now = now or (lambda: datetime.now(timezone.utc))
    monotonic = monotonic or time.monotonic

    timestamp = now().isoformat(timespec="milliseconds").replace("+00:00", "Z")
    deadline = monotonic() + timeout_seconds
    # Not a `with` block: its exit waits for every thread, so a check stuck on
    # a TCP connect would hold the response past the deadline. The stuck
    # thread ends on its own when the connect gives up.
    executor = ThreadPoolExecutor(max_workers=len(checks))
    try:
        futures = {
            name: executor.submit(_run_in_app_context, app, check)
            for name, check in checks.items()
        }
        services = {
            name: _check_result(name, future, deadline, monotonic)
            for name, future in futures.items()
        }
    finally:
        executor.shutdown(wait=False, cancel_futures=True)

    if services["metadataDatabase"]["status"] == UNHEALTHY:
        status, http_status = UNHEALTHY, 503
    elif any(service["status"] != HEALTHY for service in services.values()):
        status, http_status = DEGRADED, 200
    else:
        status, http_status = HEALTHY, 200

    body = {
        "status": status,
        "timestamp": timestamp,
        "services": services,
        "build": {
            "version": version_reader(),
            "supersetVersion": app.config.get("VERSION_STRING", "unknown"),
        },
    }
    return body, http_status


@gc_health_blueprint.route("/gc/health")
def gc_health():
    body, http_status = build_health(current_app._get_current_object())
    response = jsonify(body)
    response.status_code = http_status
    response.headers["Cache-Control"] = "no-store"
    return response
