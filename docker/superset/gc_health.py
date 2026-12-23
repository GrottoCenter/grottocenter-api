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
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeoutError
from datetime import datetime, timezone

from flask import Blueprint, current_app, jsonify

logger = logging.getLogger(__name__)

# Bounds the whole probe: both checks run in parallel and share this budget.
HEALTH_CHECK_TIMEOUT_SECONDS = 5

# Concurrent requests share one probe, and its result is served for this long,
# so the public endpoint cannot open connections or threads faster than one
# probe per CACHE_SECONDS per worker.
CACHE_SECONDS = 5

# Below the budget, so the driver's error (host, cause) usually arrives and is
# logged before the probe gives up. libpq applies it to each address of the
# host, so a name with several addresses can still take longer.
CONNECT_TIMEOUT_SECONDS = 3

# Every connection the checks open gives up within seconds: connect,
# statement, and unacknowledged data on an established socket. A check that
# outlives the deadline then frees its thread within seconds, instead of
# after the OS TCP timeout (about 2 minutes).
CONNECT_ARGS = {
    "connect_timeout": CONNECT_TIMEOUT_SECONDS,
    "options": f"-c statement_timeout={HEALTH_CHECK_TIMEOUT_SECONDS * 1000}",
    "tcp_user_timeout": HEALTH_CHECK_TIMEOUT_SECONDS * 1000,
}

# Written by the Dockerfile from the GIT_SHA build arg.
VERSION_FILE = "/app/superset/static/assets/version.txt"

# Production's data source. The local stack imports `export/`, whose data
# source has another name, so docker-compose.superset.yml sets this variable.
DATA_DATABASE_NAME = os.environ.get("GC_HEALTH_DATA_DATABASE", "GrottoCenter")

HEALTHY = "healthy"
DEGRADED = "degraded"
UNHEALTHY = "unhealthy"

gc_health_blueprint = Blueprint("gc_health", __name__)


class DataDatabaseNotFound(Exception):
    """The Superset database named DATA_DATABASE_NAME does not exist."""


def merge_connect_args(stored):
    """The data source's own `connect_args` (e.g. `sslmode`), with CONNECT_ARGS on top.

    The timeouts always win. A stored `options` is kept, and the
    statement_timeout is appended to it.
    """
    merged = {**stored, **CONNECT_ARGS}
    if stored.get("options"):
        merged["options"] = f"{stored['options']} {CONNECT_ARGS['options']}"
    return merged


def create_probe_engine(uri, connect_args=None):
    """An engine that holds no pooled connection and obeys CONNECT_ARGS.

    The checks never use Superset's own metadata pool: a check stuck on a
    connect would otherwise hold one of its connections, and enough of them
    would exhaust it for every page and login.
    """
    # Imported here: superset_config.py imports this module at load time.
    from sqlalchemy import create_engine
    from sqlalchemy.pool import NullPool

    return create_engine(
        uri, poolclass=NullPool, connect_args=connect_args or CONNECT_ARGS
    )


_metadata_engine = None
_metadata_engine_lock = threading.Lock()


def get_metadata_engine():
    global _metadata_engine  # pylint: disable=global-statement
    with _metadata_engine_lock:
        if _metadata_engine is None:
            _metadata_engine = create_probe_engine(
                current_app.config["SQLALCHEMY_DATABASE_URI"]
            )
        return _metadata_engine


def check_metadata_database():
    """Run `SELECT 1` on Superset's metadata database."""
    from sqlalchemy import text

    with get_metadata_engine().connect() as connection:
        connection.execute(text("SELECT 1"))


def check_data_database():
    """Run `SELECT 1` on the database the dashboards read.

    Uses the data source's stored URI (credentials included) and the
    `connect_args` of its engine parameters, which for Postgres
    `get_extra()` fills with its server certificate too. An SSH tunnel is
    not opened (see README).
    """
    from sqlalchemy import text
    from sqlalchemy.orm import Session
    from superset.models.core import Database

    with Session(bind=get_metadata_engine()) as session:
        database = (
            session.query(Database)
            .filter_by(database_name=DATA_DATABASE_NAME)
            .one_or_none()
        )
        if database is None:
            raise DataDatabaseNotFound(DATA_DATABASE_NAME)
        uri = database.sqlalchemy_uri_decrypted
        stored_args = (
            database.get_extra().get("engine_params", {}).get("connect_args", {})
        )
    # The session is closed here: no metadata connection is held while the
    # data database connect below can hang.
    engine = create_probe_engine(uri, merge_connect_args(stored_args))
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    finally:
        engine.dispose()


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


class SharedProbe:
    """Runs one probe at a time and serves its result for `ttl_seconds`.

    Callers that arrive while a probe runs wait for that probe (at most the
    timeout budget) instead of starting their own.
    """

    def __init__(self, run, ttl_seconds=CACHE_SECONDS, monotonic=time.monotonic):
        self._run = run
        self._ttl_seconds = ttl_seconds
        self._monotonic = monotonic
        self._lock = threading.Lock()
        self._result = None
        self._expires_at = 0.0
        self._in_flight = None

    def get(self, app):
        with self._lock:
            if self._result is not None and self._monotonic() < self._expires_at:
                return self._result
            future = self._in_flight
            owner = future is None
            if owner:
                future = Future()
                self._in_flight = future
        if not owner:
            return future.result()
        try:
            result = self._run(app)
        except BaseException as error:
            with self._lock:
                self._in_flight = None
            future.set_exception(error)
            raise
        with self._lock:
            self._result = result
            self._expires_at = self._monotonic() + self._ttl_seconds
            self._in_flight = None
        future.set_result(result)
        return result


shared_probe = SharedProbe(lambda app: build_health(app))


@gc_health_blueprint.route("/gc/health")
def gc_health():
    body, http_status = shared_probe.get(current_app._get_current_object())
    response = jsonify(body)
    response.status_code = http_status
    response.headers["Cache-Control"] = "no-store"
    return response
