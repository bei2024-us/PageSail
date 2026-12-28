"""Architecture boundary checks for backend services."""

from __future__ import annotations

import ast
from pathlib import Path

from app.api.v1 import rag as rag_api
from app.schemas.rag import RagInlineResponse
from app.services import rag_cache


def test_services_do_not_import_api_layer() -> None:
    services_dir = Path(__file__).resolve().parents[1] / "app" / "services"
    violations: list[tuple[str, int, str]] = []
    for path in sorted(services_dir.glob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name == "app.api" or alias.name.startswith("app.api."):
                        violations.append((path.name, node.lineno, alias.name))
            elif isinstance(node, ast.ImportFrom):
                module = node.module or ""
                if module == "app.api" or module.startswith("app.api."):
                    violations.append((path.name, node.lineno, module))
    assert violations == [], f"Unexpected services -> app.api imports: {violations}"


def test_rag_api_and_service_share_inline_cache() -> None:
    assert rag_api.clear_inline_rag_cache is rag_cache.clear_inline_rag_cache
    assert rag_api._inline_cache is rag_cache._inline_cache
    assert rag_api._device_cache_generations is rag_cache._device_cache_generations

    rag_cache.clear_inline_rag_cache()
    device = "device-boundary-check"
    gen = rag_cache._capture_cache_generation(device)
    key = (device, "query-hash", 5, "", "__all__", "col")
    response = RagInlineResponse(hits=[])
    rag_cache._cache_response(
        key,
        response,
        device_uuid=device,
        expected_generation=gen,
        metadatas=[],
    )
    assert key in rag_api._inline_cache
    assert rag_api.clear_inline_rag_cache(device_uuid=device) == 1
    assert key not in rag_cache._inline_cache
