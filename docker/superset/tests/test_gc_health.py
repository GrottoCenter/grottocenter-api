"""Unit tests for the /gc/health endpoint.

Most tests stub the database checks to pin the status rules, the timeout,
the response shape and that no error detail reaches the body. TestChecks
runs the real check functions against SQLite stand-ins. They need Flask and
SQLAlchemy, so run them in the Superset image (see README).
"""

import importlib.util
import json
import os
import sys
import threading
import time
import types
from datetime import datetime, timezone

import pytest
import yaml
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
    raise DataDatabaseNotFound("GrottoCenter")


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
        # A fresh cache per test, or one test's result is served to the next.
        monkeypatch.setattr(
            gc_health, "shared_probe", gc_health.SharedProbe(gc_health.build_health)
        )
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



class TestSharedProbe:
    def make(self, ttl_seconds=5):
        clock = {"now": 100.0}
        calls = []

        def run(app):
            calls.append(app)
            return ({"run": len(calls)}, 200)

        probe = gc_health.SharedProbe(run, ttl_seconds=ttl_seconds, monotonic=lambda: clock["now"])
        return probe, calls, clock

    def test_serves_the_cached_result_within_the_ttl(self):
        probe, calls, clock = self.make()
        assert probe.get("app") == ({"run": 1}, 200)
        clock["now"] += 4.9
        assert probe.get("app") == ({"run": 1}, 200)
        assert len(calls) == 1

    def test_probes_again_after_the_ttl(self):
        probe, calls, clock = self.make()
        probe.get("app")
        clock["now"] += 5
        assert probe.get("app") == ({"run": 2}, 200)
        assert len(calls) == 2

    def test_concurrent_callers_share_one_probe(self):
        started, release = threading.Event(), threading.Event()
        calls = []

        def slow_run(app):
            calls.append(app)
            started.set()
            release.wait(5)
            return ({"run": len(calls)}, 200)

        probe = gc_health.SharedProbe(slow_run)
        results = []
        threads = [threading.Thread(target=lambda: results.append(probe.get("app"))) for _ in range(5)]
        threads[0].start()
        assert started.wait(5)
        for thread in threads[1:]:
            thread.start()
        time.sleep(0.05)
        release.set()
        for thread in threads:
            thread.join(5)
        assert len(calls) == 1
        assert results == [({"run": 1}, 200)] * 5

    def test_a_failed_probe_is_not_cached(self):
        attempts = []

        def flaky_run(app):
            attempts.append(app)
            if len(attempts) == 1:
                raise RuntimeError("boom")
            return ({"run": len(attempts)}, 200)

        probe = gc_health.SharedProbe(flaky_run)
        with pytest.raises(RuntimeError):
            probe.get("app")
        assert probe.get("app") == ({"run": 2}, 200)


class FakeConnection:
    def __init__(self, log):
        self.log = log

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.log.append("close")

    def execute(self, statement):
        self.log.append(str(statement))


class FakeProbeEngine:
    def __init__(self, uri, metadata_engine, log):
        self.uri = uri
        self.metadata_engine = metadata_engine
        self.log = log

    def connect(self):
        # How many metadata connections are checked out while this connect runs.
        self.log.append(("metadata checked out", self.metadata_engine.pool.checkedout()))
        return FakeConnection(self.log)

    def dispose(self):
        self.log.append("dispose")


class TestChecks:
    """The real check functions, with SQLite standing in for Postgres."""

    @pytest.fixture
    def metadata(self, monkeypatch, tmp_path):
        from sqlalchemy import Column, Integer, String, create_engine
        from sqlalchemy.orm import declarative_base
        from sqlalchemy.pool import QueuePool

        base = declarative_base()

        class Database(base):  # mirrors the columns of Superset's `dbs` used here
            __tablename__ = "dbs"
            id = Column(Integer, primary_key=True)
            database_name = Column(String)
            uri = Column(String)
            extra = Column(String)

            @property
            def sqlalchemy_uri_decrypted(self):
                return self.uri

            def get_extra(self):
                return json.loads(self.extra or "{}")

        # A pool that counts checked-out connections (SQLite defaults to none).
        engine = create_engine(f"sqlite:///{tmp_path / 'meta.db'}", poolclass=QueuePool)
        base.metadata.create_all(engine)
        with engine.begin() as connection:
            connection.execute(
                Database.__table__.insert(),
                [
                    {
                        "database_name": "GrottoCenter",
                        "uri": "postgresql://u:p@data/grottoce",
                        "extra": json.dumps(
                            {
                                "engine_params": {
                                    "connect_args": {
                                        "sslmode": "require",
                                        "connect_timeout": 60,
                                        "options": "-c search_path=public",
                                    }
                                }
                            }
                        ),
                    },
                    {"database_name": "Bare", "uri": "postgresql://u:p@bare/db", "extra": None},
                ],
            )

        superset = types.ModuleType("superset")
        models = types.ModuleType("superset.models")
        core = types.ModuleType("superset.models.core")
        core.Database = Database
        monkeypatch.setitem(sys.modules, "superset", superset)
        monkeypatch.setitem(sys.modules, "superset.models", models)
        monkeypatch.setitem(sys.modules, "superset.models.core", core)
        monkeypatch.setattr(gc_health, "get_metadata_engine", lambda: engine)

        log = []
        monkeypatch.setattr(
            gc_health,
            "create_probe_engine",
            lambda uri, connect_args=None: FakeProbeEngine(uri, engine, log),
        )
        return {"engine": engine, "log": log}

    def test_data_check_runs_select_1_on_the_stored_uri_and_disposes(self, metadata, monkeypatch):
        calls = []
        real_factory = gc_health.create_probe_engine
        monkeypatch.setattr(
            gc_health,
            "create_probe_engine",
            lambda uri, connect_args=None: calls.append((uri, connect_args)) or real_factory(uri),
        )
        gc_health.check_data_database()
        assert calls == [
            (
                "postgresql://u:p@data/grottoce",
                {
                    "sslmode": "require",
                    "connect_timeout": 3,
                    "options": "-c search_path=public -c statement_timeout=5000",
                    "tcp_user_timeout": 5000,
                },
            )
        ]
        assert "SELECT 1" in metadata["log"]
        assert metadata["log"][-1] == "dispose"

    def test_data_check_holds_no_metadata_connection_while_connecting(self, metadata):
        gc_health.check_data_database()
        counts = [entry[1] for entry in metadata["log"] if isinstance(entry, tuple)]
        assert counts == [0]

    def test_data_source_without_engine_params_gets_the_probe_timeouts(self, metadata, monkeypatch):
        calls = []
        monkeypatch.setattr(gc_health, "DATA_DATABASE_NAME", "Bare")
        monkeypatch.setattr(
            gc_health,
            "create_probe_engine",
            lambda uri, connect_args=None: calls.append((uri, connect_args)) or FakeProbeEngine(uri, metadata["engine"], metadata["log"]),
        )
        gc_health.check_data_database()
        assert calls == [
            (
                "postgresql://u:p@bare/db",
                {"connect_timeout": 3, "options": "-c statement_timeout=5000", "tcp_user_timeout": 5000},
            )
        ]

    def test_missing_data_database_raises_not_found(self, metadata, monkeypatch):
        monkeypatch.setattr(gc_health, "DATA_DATABASE_NAME", "Nope")
        with pytest.raises(DataDatabaseNotFound):
            gc_health.check_data_database()
        assert metadata["log"] == []

    def test_metadata_check_runs_select_1(self, metadata):
        gc_health.check_metadata_database()  # raises if the query fails

    def test_probe_engine_has_no_pool_and_bounded_connections(self, monkeypatch):
        import sqlalchemy
        from sqlalchemy.pool import NullPool

        calls = []
        monkeypatch.setattr(sqlalchemy, "create_engine", lambda uri, **kwargs: calls.append((uri, kwargs)))
        gc_health.create_probe_engine("postgresql://u:p@host/db")
        assert calls == [
            (
                "postgresql://u:p@host/db",
                {
                    "poolclass": NullPool,
                    "connect_args": {
                        "connect_timeout": 3,
                        "options": "-c statement_timeout=5000",
                        "tcp_user_timeout": 5000,
                    },
                },
            )
        ]

    def test_metadata_engine_is_built_once_from_the_app_config(self, monkeypatch):
        built = []
        monkeypatch.setattr(gc_health, "_metadata_engine", None)
        monkeypatch.setattr(gc_health, "create_probe_engine", lambda uri, connect_args=None: built.append(uri) or object())
        flask_app = Flask(__name__)
        flask_app.config["SQLALCHEMY_DATABASE_URI"] = "postgresql://meta/superset_meta"
        with flask_app.app_context():
            first = gc_health.get_metadata_engine()
            assert gc_health.get_metadata_engine() is first
        assert built == ["postgresql://meta/superset_meta"]


class TestMergeConnectArgs:
    def test_timeouts_override_stored_values(self):
        merged = gc_health.merge_connect_args({"connect_timeout": 60, "tcp_user_timeout": 0})
        assert merged["connect_timeout"] == 3
        assert merged["tcp_user_timeout"] == 5000

    def test_other_stored_arguments_are_kept(self):
        merged = gc_health.merge_connect_args({"sslmode": "verify-full", "sslrootcert": "/etc/ssl/cert.pem"})
        assert merged["sslmode"] == "verify-full"
        assert merged["sslrootcert"] == "/etc/ssl/cert.pem"

    def test_stored_options_keep_their_settings(self):
        merged = gc_health.merge_connect_args({"options": "-c search_path=gc"})
        assert merged["options"] == "-c search_path=gc -c statement_timeout=5000"

    def test_empty_stored_options_are_replaced(self):
        assert gc_health.merge_connect_args({"options": ""})["options"] == "-c statement_timeout=5000"

    def test_stored_arguments_are_not_mutated(self):
        stored = {"options": "-c search_path=gc"}
        gc_health.merge_connect_args(stored)
        assert stored == {"options": "-c search_path=gc"}


class TestDataDatabaseName:
    def test_default_is_productions_data_source(self, monkeypatch):
        monkeypatch.delenv("GC_HEALTH_DATA_DATABASE", raising=False)
        # A separate copy: reloading gc_health itself would replace its classes
        # for every test that runs after this one.
        spec = importlib.util.spec_from_file_location("gc_health_fresh", gc_health.__file__)
        fresh = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(fresh)
        assert fresh.DATA_DATABASE_NAME == "GrottoCenter"

    def test_local_stack_names_the_exported_data_source(self):
        here = os.path.dirname(__file__)
        with open(os.path.join(here, "..", "export", "databases", "Grottocenter_PostgreSQL.yaml")) as f:
            exported = yaml.safe_load(f)["database_name"]
        with open(os.path.join(here, "..", "..", "docker-compose.superset.yml")) as f:
            environment = yaml.safe_load(f)["services"]["superset"]["environment"]
        assert f"GC_HEALTH_DATA_DATABASE={exported}" in environment
