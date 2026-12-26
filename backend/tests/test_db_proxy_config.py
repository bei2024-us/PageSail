import unittest
from unittest.mock import Mock, patch

from app.core import db


class SupabaseProxyConfigTests(unittest.TestCase):
    def tearDown(self) -> None:
        db.get_supabase_client.cache_clear()

    def test_supabase_client_respects_proxy_trust_setting(self) -> None:
        db.get_supabase_client.cache_clear()
        fake_http_client = Mock()
        fake_supabase_client = Mock()

        with (
            patch.object(db.settings, "ai_trust_env_proxy", False),
            patch.object(db.httpx, "Client", return_value=fake_http_client) as httpx_client,
            patch.object(db, "create_client", return_value=fake_supabase_client) as create_client,
        ):
            result = db.get_supabase_client()

        httpx_client.assert_called_once()
        self.assertEqual(httpx_client.call_args.kwargs["trust_env"], False)
        self.assertEqual(httpx_client.call_args.kwargs["timeout"], db.upstream_timeout(60.0))
        options = create_client.call_args.kwargs["options"]
        self.assertIs(options.httpx_client, fake_http_client)
        self.assertIs(result, fake_supabase_client)


if __name__ == "__main__":
    unittest.main()
