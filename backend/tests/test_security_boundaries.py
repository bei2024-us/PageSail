import unittest
from unittest.mock import patch

from fastapi import HTTPException
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import documents as documents_api
from app.core import deps
from app.core.deps import get_device_uuid
from app.core.security import validate_public_http_url, validate_redirect_url


_VALID_UUID = "11111111-1111-1111-1111-111111111111"
_SECRET = "a" * 32


class _DeviceAuthTable:
    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}
        self.mode = ""
        self.filters: dict[str, str] = {}
        self.payload = None

    def select(self, _fields):
        self.mode = "select"
        self.filters = {}
        return self

    def insert(self, payload):
        self.mode = "insert"
        self.payload = payload
        return self

    def eq(self, key, value):
        self.filters[key] = value
        return self

    def limit(self, _count):
        return self

    def execute(self):
        if self.mode == "select":
            device_uuid = self.filters.get("device_uuid")
            row = self.rows.get(device_uuid)
            return type("Result", (), {"data": [row] if row else []})()
        if self.mode == "insert":
            payload = dict(self.payload)
            device_uuid = payload["device_uuid"]
            if device_uuid in self.rows:
                raise RuntimeError("duplicate key")
            self.rows[device_uuid] = payload
            return type("Result", (), {"data": [payload]})()
        return type("Result", (), {"data": []})()


class _DeviceAuthClient:
    def __init__(self, table: _DeviceAuthTable, *, existing_tables: dict[str, list[dict]] | None = None) -> None:
        self.table_client = table
        self.existing_tables = existing_tables or {}

    def table(self, name: str):
        if name == "device_auth":
            return self.table_client
        if name in ("documents", "mind_sync_archives"):
            rows = self.existing_tables.get(name, [])
            query = _DeviceAuthTable()
            query.execute = lambda: type("Result", (), {"data": rows[:1]})()  # type: ignore[method-assign]
            return query
        raise AssertionError(f"Unexpected table: {name}")


class DeviceSecretAuthTest(unittest.TestCase):
    def test_device_secret_binds_then_rejects_mismatch(self):
        table = _DeviceAuthTable()
        with (
            patch.object(deps.settings, "device_secret_auth_required", True),
            patch.object(deps, "get_supabase_client", return_value=_DeviceAuthClient(table)),
        ):
            self.assertEqual(deps.get_device_uuid(_VALID_UUID, _SECRET), _VALID_UUID)
            self.assertEqual(deps.get_device_uuid(_VALID_UUID, _SECRET), _VALID_UUID)
            with self.assertRaises(HTTPException) as ctx:
                deps.get_device_uuid(_VALID_UUID, "b" * 32)

        self.assertEqual(ctx.exception.status_code, 403)

    def test_device_secret_required_rejects_missing_secret(self):
        with patch.object(deps.settings, "device_secret_auth_required", True):
            with self.assertRaises(HTTPException) as ctx:
                deps.get_device_uuid(_VALID_UUID, None)
        self.assertEqual(ctx.exception.status_code, 401)

    def test_ensure_uuid_normalizes_uppercase_and_compact_uuids(self):
        compact = "11111111111111111111111111111111"
        self.assertEqual(deps.ensure_uuid(f"  {_VALID_UUID.upper()}  ", field="X-Device-UUID"), _VALID_UUID)
        self.assertEqual(deps.ensure_uuid(compact, field="X-Device-UUID"), _VALID_UUID)

    def test_legacy_unbound_device_with_existing_data_blocks_tofu_bind_unless_allowed(self):
        table = _DeviceAuthTable()
        client = _DeviceAuthClient(table, existing_tables={"documents": [{"id": "doc-1"}]})
        with (
            patch.object(deps.settings, "device_secret_auth_required", True),
            patch.object(deps.settings, "allow_legacy_unbound_device_bind", False),
            patch.object(deps, "get_supabase_client", return_value=client),
        ):
            with self.assertRaises(HTTPException) as ctx:
                deps.get_device_uuid(_VALID_UUID, _SECRET)
            self.assertEqual(ctx.exception.status_code, 403)
            self.assertEqual(ctx.exception.detail["code"], "legacy_device_bind_required")
            self.assertEqual(table.rows, {})

        with (
            patch.object(deps.settings, "device_secret_auth_required", True),
            patch.object(deps.settings, "allow_legacy_unbound_device_bind", True),
            patch.object(deps, "get_supabase_client", return_value=client),
        ):
            self.assertEqual(deps.get_device_uuid(_VALID_UUID, _SECRET), _VALID_UUID)
            self.assertIn(_VALID_UUID, table.rows)

    def test_production_startup_rejects_disabled_device_secret_auth(self):
        import main as backend_main

        with (
            patch.object(backend_main.settings, "app_env", "production"),
            patch.object(backend_main.settings, "device_secret_auth_required", False),
        ):
            with self.assertRaises(RuntimeError):
                backend_main.validate_startup_security_invariants()

        with (
            patch.object(backend_main.settings, "app_env", "production"),
            patch.object(backend_main.settings, "device_secret_auth_required", True),
        ):
            backend_main.validate_startup_security_invariants()


class OutboundUrlGuardTest(unittest.TestCase):
    def test_rejects_loopback_and_link_local_urls(self):
        for url in ("http://127.0.0.1:8000", "http://[::1]/", "http://169.254.169.254/latest"):
            with self.assertRaises(HTTPException):
                validate_public_http_url(url)

    def test_rejects_dns_that_resolves_to_private_ip(self):
        with patch(
            "app.core.security.socket.getaddrinfo",
            return_value=[(None, None, None, "", ("10.0.0.8", 0))],
        ):
            with self.assertRaises(HTTPException):
                validate_public_http_url("https://internal.example.test/article")

    def test_allows_fake_ip_dns_for_public_domain_but_not_literal_ip(self):
        from app.core.config import settings
        with patch(
            "app.core.security.socket.getaddrinfo",
            return_value=[(None, None, None, "", ("198.18.0.21", 0))],
        ):
            # Default production mode blocks fake-IP DNS addresses.
            with self.assertRaises(HTTPException):
                validate_public_http_url("https://example.com/audio.mp3")
            # Local dev opt-in allows fake-IP DNS for public domains while still blocking literal IPs.
            with patch.object(settings, "allow_fake_ip_dns", True):
                self.assertEqual(
                    validate_public_http_url("https://example.com/audio.mp3"),
                    "https://example.com/audio.mp3",
                )
                with self.assertRaises(HTTPException):
                    validate_public_http_url("https://198.18.0.21/audio.mp3")

    def test_respects_optional_host_allowlist(self):
        with patch(
            "app.core.security.socket.getaddrinfo",
            return_value=[(None, None, None, "", ("93.184.216.34", 0))],
        ):
            self.assertEqual(
                validate_public_http_url("https://example.com/article", allowed_hosts={"example.com"}),
                "https://example.com/article",
            )
            with self.assertRaises(HTTPException):
                validate_public_http_url("https://other.example/article", allowed_hosts={"example.com"})

    def test_redirect_target_is_validated(self):
        with self.assertRaises(HTTPException):
            validate_redirect_url("https://example.com/article", "http://127.0.0.1/admin")


class UploadGuardTest(unittest.TestCase):
    def setUp(self) -> None:
        app = FastAPI()
        app.include_router(documents_api.router)
        app.dependency_overrides[get_device_uuid] = lambda: _VALID_UUID
        self.client = TestClient(app)

    def test_rejects_extension_mismatched_magic_before_db_write(self):
        with patch.object(documents_api, "get_supabase_client") as mock_db:
            response = self.client.post(
                "/api/v1/documents/upload",
                files={"file": ("fake.pdf", b"not a pdf", "application/pdf")},
            )

        self.assertEqual(response.status_code, 415)
        mock_db.assert_not_called()

    def test_rejects_oversized_upload_before_db_write(self):
        with (
            patch.object(documents_api.settings, "document_upload_max_bytes", 4),
            patch.object(documents_api, "get_supabase_client") as mock_db,
        ):
            response = self.client.post(
                "/api/v1/documents/upload",
                files={"file": ("large.pdf", b"%PDF-1.4\n", "application/pdf")},
            )

        self.assertEqual(response.status_code, 413)
        mock_db.assert_not_called()


if __name__ == "__main__":
    unittest.main()
