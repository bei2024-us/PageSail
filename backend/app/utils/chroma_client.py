"""ChromaDB client helpers for local persistent vector store."""

from __future__ import annotations

import logging

import chromadb
from chromadb.api.models.Collection import Collection

from app.core.config import settings

logger = logging.getLogger(__name__)
DEFAULT_COLLECTION_NAME = "readverse_chunks_qwen_v4_2048"


def get_chroma_client() -> chromadb.PersistentClient:
    """Create a persistent ChromaDB client."""
    return chromadb.PersistentClient(path=settings.chroma_persist_path)


def get_active_collection_name(collection_name: str | None = None) -> str:
    if name := (collection_name or "").strip():
        return name
    if settings.chroma_use_v2_cosine_collection:
        return settings.chroma_v2_collection_name
    return settings.chroma_collection_name or DEFAULT_COLLECTION_NAME


def get_collection_space(collection: object) -> str | None:
    config = getattr(collection, "configuration_json", None)
    hnsw = config.get("hnsw") if isinstance(config, dict) else None
    space = hnsw.get("space") if isinstance(hnsw, dict) else None
    if isinstance(space, str) and space.strip():
        return space.strip().lower()
    metadata = getattr(collection, "metadata", None)
    space = metadata.get("hnsw:space") if isinstance(metadata, dict) else None
    if isinstance(space, str) and space.strip():
        return space.strip().lower()
    return None


def get_or_create_collection(
    collection_name: str | None = None, *, distance_space: str | None = None
) -> Collection:
    client = get_chroma_client()
    name = get_active_collection_name(collection_name)
    if distance_space is None and (
        settings.chroma_use_v2_cosine_collection or name == settings.chroma_v2_collection_name
    ):
        distance_space = settings.chroma_distance_space
    if distance_space:
        expected = distance_space.strip().lower()
        collection = client.get_or_create_collection(
            name=name, configuration={"hnsw": {"space": expected}}
        )
        actual = get_collection_space(collection)
        if actual and actual != expected:
            logger.warning("Chroma collection %s distance space mismatch: expected=%s actual=%s",
                           name, distance_space, actual)
        return collection
    return client.get_or_create_collection(name=name)


def get_or_create_cosine_collection(
    collection_name: str | None = None, *, client: object | None = None
) -> Collection:
    if client is None:
        client = get_chroma_client()
    return client.get_or_create_collection(
        name=(collection_name or "").strip() or settings.chroma_v2_collection_name,
        configuration={"hnsw": {"space": "cosine"}},
    )
