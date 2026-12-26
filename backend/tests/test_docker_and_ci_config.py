"""Offline contracts for the container and GitHub Actions configuration."""

import json
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
HEALTH_URL = "http://127.0.0.1:8000/health"


def test_dockerfile_runtime():
    dockerfile = (BACKEND / "Dockerfile").read_text().replace("\\\n", " ")
    builder, runtime = dockerfile.split("FROM python:3.12-slim AS runtime")
    assert "FROM python:3.12-slim AS builder" in builder
    assert "/opt/venv/bin/pip check" in builder
    assert "COPY --from=builder" in runtime
    assert "PYTHONDONTWRITEBYTECODE=1" in runtime
    assert "PYTHONUNBUFFERED=1" in runtime
    lines = runtime.splitlines()
    assert [line for line in lines if line.startswith("USER ")] == ["USER 10001:10001"]
    command = next(line for line in lines if line.startswith("CMD "))
    assert json.loads(command.removeprefix("CMD "))[:4] == ["python", "-m", "uvicorn", "main:app"]


def test_dockerignore_exclusions():
    patterns = (BACKEND / ".dockerignore").read_text().splitlines()
    assert {
        ".env", ".env.*", ".venv/", "chroma_data/", "tests/", ".mypy_cache/", ".ruff_cache/", "*.pyo",
    } <= set(patterns)


def test_compose_services():
    services = yaml.safe_load((ROOT / "docker-compose.yml").read_text())["services"]
    backend, worker = services["backend"], services["worker"]
    for service, cpus, memory in ((backend, "1.5", "1536M"), (worker, "1.0", "1024M")):
        assert service["build"]["target"] == "runtime"
        assert service["env_file"] == [{"path": ".env", "required": False}]
        assert "no-new-privileges:true" in service["security_opt"]
        assert service["deploy"]["resources"]["limits"] == {"cpus": cpus, "memory": memory}

    assert backend["ports"] == ["127.0.0.1:8000:8000"]
    probe = backend["healthcheck"]["test"]
    assert probe[:3] == ["CMD", "python", "-c"]
    assert HEALTH_URL in probe[3]
    assert "urllib.request.build_opener(urllib.request.ProxyHandler({})).open(" in probe[3]
    dockerfile = (BACKEND / "Dockerfile").read_text().replace("\\\n", " ")
    healthcheck = next(line for line in dockerfile.splitlines() if line.startswith("HEALTHCHECK "))
    assert json.loads(healthcheck.split(" CMD ", 1)[1]) == probe[1:]

    assert worker["profiles"] == ["worker"]
    assert worker["command"] == ["python", "-m", "app.worker"]
    assert worker["healthcheck"]["disable"] is True
    assert worker["depends_on"]["backend"]["condition"] == "service_healthy"


def test_offline_ci():
    workflow = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())
    assert workflow["permissions"] == {"contents": "read"}
    for event in ("push", "pull_request"):
        assert workflow["on"][event]["branches"] == ["main"]
    jobs = workflow["jobs"]
    assert {"backend-offline-test", "frontend-lint-test-build", "docker-compose-validate"} <= jobs.keys()
    env = jobs["backend-offline-test"]["env"]
    assert env["SUPABASE_URL"] == "https://offline.invalid"
    assert env["SUPABASE_SERVICE_KEY"] == "offline-test"
    assert jobs["backend-offline-test"]["timeout-minutes"] == 15
    assert jobs["frontend-lint-test-build"]["timeout-minutes"] == 15
    assert jobs["docker-compose-validate"]["timeout-minutes"] == 20

    backend_steps = jobs["backend-offline-test"]["steps"]
    setup = next(step["with"] for step in backend_steps if step.get("uses", "").startswith("actions/setup-python@"))
    assert setup["cache"] == "pip"
    assert {"backend/requirements.txt", "backend/constraints-deploy.txt"} <= set(setup["cache-dependency-path"].splitlines())
    installs = [step["run"] for step in backend_steps if "pip install" in step.get("run", "")]
    assert installs and all("--no-cache-dir" not in command for command in installs)

    frontend_steps = jobs["frontend-lint-test-build"]["steps"]
    assert any("node --import tsx --test $(find src scripts " in step.get("run", "") for step in frontend_steps)
    commands = [step.get("run") for step in jobs["docker-compose-validate"]["steps"]]
    assert commands.index("docker compose --profile worker config --quiet") < commands.index("docker compose build backend")
