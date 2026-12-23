"""Unit tests for the /gc/health endpoint.

The database checks are stubbed: these tests pin the status rules, the
timeout, the response shape and that no error detail reaches the body.
They need Flask, so run them in the Superset image (see README).
"""

import os
import sys
import threading
import time
from datetime import datetime, timezone

import pytest
from flask import Flask

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import gc_health
from gc_health import DataDatabaseNotFound, build_health

FIXED_NOW = datetime(2026, 12, 23, 18, 33, 15, 760000, tzinfo=timezone.utc)


def ok():
    return None


def fail():
    raise RuntimeError("password authentication failed for user secret_user at db.internal")


def not_found():
    raise DataDatabaseNotFound("Grottocenter_PostgreSQL")


@pytest.fixture
def app():
    flask_app = Flask(__name__)
    flask_app.config["VERSION_STRING"] = "6.1.0"
    flask_app.register_blueprint(gc_health.gc_health_blueprint)
    return flask_app


def run(app, metadata=ok, data=ok, timeout_seconds=1, version="abc-1-1"):
    return build_health(
        app,
        checks={"metadataDatabase": metadata, "dataDatabase": data},
        timeout_seconds=timeout_seconds,
        version_reader=lambda: version,
        now=lambda: FIXED_NOW,
    )


class TestStatus:
    def test_all_reachable_is_healthy_200(self, app):
        body, http_status = run(app)
        assert http_status == 200
        assert body == {
            "status": "healthy",
            "timestamp": "2026-12-23T18:33:15.760Z",
            "services": {
                "metadataDatabase": {
                    "status": "healthy",
                    "message": "Metadata database connection successful",
                },
                "dataDatabase": {
                    "status": "healthy",
                    "message": "Data database connection successful",
                },
            },
            "build": {"version": "abc-1-1", "supersetVersion": "6.1.0"},
        }

    def test_data_database_down_is_degraded_200(self, app):
        body, http_status = run(app, data=fail)
        assert http_status == 200
        assert body["status"] == "degraded"
        assert body["services"]["dataDatabase"] == {
            "status": "unhealthy",
            "message": "Data database connection failed",
        }
        assert body["services"]["metadataDatabase"]["status"] == "healthy"

    def test_metadata_database_down_is_unhealthy_503(self, app):
        body, http_status = run(app, metadata=fail)
        assert http_status == 503
        assert body["status"] == "unhealthy"
        assert body["services"]["metadataDatabase"] == {
            "status": "unhealthy",
            "message": "Metadata database connection failed",
        }

    def test_unhealthy_wins_over_degraded(self, app):
        body, http_status = run(app, metadata=fail, data=fail)
        assert (body["status"], http_status) == ("unhealthy", 503)

    @pytest.mark.parametrize(
        "metadata_ok,data_ok,expected",
        [
            (True, True, ("healthy", 200)),
            (True, False, ("degraded", 200)),
            (False, True, ("unhealthy", 503)),
            (False, False, ("unhealthy", 503)),
        ],
    )
    def test_every_combination(self, app, metadata_ok, data_ok, expected):
        body, http_status = run(
            app, metadata=ok if metadata_ok else fail, data=ok if data_ok else fail
        )
        assert (body["status"], http_status) == expected

    def test_missing_data_database_is_reported_not_configured(self, app):
        body, http_status = run(app, data=not_found)
        assert http_status == 200
        assert body["services"]["dataDatabase"] == {
            "status": "unhealthy",
            "message": "Data database not configured",
        }


class TestTimeout:
    def test_hung_check_times_out_within_budget(self, app):
        release = threading.Event()

        def hang():
            release.wait(5)

        try:
            start = time.monotonic()
            body, http_status = run(app, data=hang, timeout_seconds=0.2)
            elapsed = time.monotonic() - start
        finally:
            release.set()
        assert elapsed < 1
        assert http_status == 200
        assert body["services"]["dataDatabase"] == {
            "status": "unhealthy",
            "message": "Data database check timed out",
        }

    def test_checks_run_in_parallel_and_share_one_budget(self, app):
        release = threading.Event()

        def hang():
            release.wait(5)

        try:
            start = time.monotonic()
            body, http_status = run(app, metadata=hang, data=hang, timeout_seconds=0.3)
            elapsed = time.monotonic() - start
        finally:
            release.set()
        # Sequential waits would take 0.6 s.
        assert elapsed < 0.5
        assert http_status == 503
        assert body["services"]["metadataDatabase"]["message"] == "Metadata database check timed out"
        assert body["services"]["dataDatabase"]["message"] == "Data database check timed out"

    def test_checks_run_inside_an_app_context(self, app):
        seen = []

        def record():
            from flask import current_app

            seen.append(current_app.name)

        run(app, metadata=record, data=record)
        assert seen == [app.name, app.name]


class TestPublicBody:
    def test_error_details_stay_out_of_the_body(self, app, caplog):
        body, _ = run(app, metadata=fail, data=fail)
        serialized = repr(body)
        for secret in ("secret_user", "db.internal", "password", "RuntimeError"):
            assert secret not in serialized
        # They go to the logs instead.
        assert "secret_user" in caplog.text


class TestBuildVersion:
    def test_reads_and_strips_the_version_file(self, tmp_path):
        version_file = tmp_path / "version.txt"
        version_file.write_text("abc123-42-1\n")
        assert gc_health.read_build_version(str(version_file)) == "abc123-42-1"

    def test_missing_version_file_is_unknown(self, tmp_path):
        assert gc_health.read_build_version(str(tmp_path / "nope.txt")) == "unknown"

    def test_empty_version_file_is_unknown(self, tmp_path):
        version_file = tmp_path / "version.txt"
        version_file.write_text("\n")
        assert gc_health.read_build_version(str(version_file)) == "unknown"

    def test_missing_superset_version_is_unknown(self):
        body, _ = run(Flask(__name__))
        assert body["build"]["supersetVersion"] == "unknown"


class TestRoute:
    @pytest.fixture(autouse=True)
    def stub_checks(self, monkeypatch):
        state = {"metadata": ok, "data": ok}
        monkeypatch.setattr(gc_health, "check_metadata_database", lambda: state["metadata"]())
        monkeypatch.setattr(gc_health, "check_data_database", lambda: state["data"]())
        monkeypatch.setattr(gc_health, "read_build_version", lambda: "abc-1-1")
        return state

    def test_route_returns_json_200_without_caching(self, app):
        response = app.test_client().get("/gc/health")
        assert response.status_code == 200
        assert response.is_json
        assert response.get_json()["status"] == "healthy"
        assert response.headers["Cache-Control"] == "no-store"
        assert response.get_json()["build"] == {"version": "abc-1-1", "supersetVersion": "6.1.0"}

    def test_route_returns_503_with_body_when_metadata_is_down(self, app, stub_checks):
        stub_checks["metadata"] = fail
        response = app.test_client().get("/gc/health")
        assert response.status_code == 503
        assert response.get_json()["status"] == "unhealthy"

