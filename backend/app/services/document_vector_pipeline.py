"""Document vectorization, indexability persistence, and title sync pipeline."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from uuid import UUID

from fastapi import HTTPException

from app.schemas.document import (
    DocumentRevectorizeRequest,
    DocumentRevectorizeResponse,
    DocumentTitleUpdateRequest,
    DocumentTitleUpdateResponse,
)
from app.services.parser_provider import ParsedBlockAnchor

if TYPE_CHECKING:
    from app.services.document_parse_service import DocumentParseDeps


def persist_indexability(deps: DocumentParseDeps, client, doc_id, level: str, override: bool = False) -> bool:
    try:
        result = client.table("documents").update({
            "indexability_level": level, "indexability_override": override,
        }).eq("id", str(doc_id)).execute()
        return bool(result.data)
    except Exception as exc:
        if not deps.missing_source_columns(exc):
            deps.logger.warning("Could not persist indexability: doc_id=%s", doc_id)
        return False

def find_existing_link_document(
    deps: DocumentParseDeps,
    *,
    client,
    device_uuid: str,
    source_url: str,
) -> dict | None:
    for candidate in deps.link_url_lookup_candidates(source_url):
        try:
            result = (
                client.table("documents")
                .select("id, device_uuid, title, raw_content, source_url, created_at, updated_at, document_type, parse_status")
                .eq("device_uuid", device_uuid)
                .eq("source_url", candidate)
                .limit(1)
                .execute()
            )
        except Exception as exc:
            deps.logger.warning("link document dedupe lookup failed, continuing with insert: %s", exc)
            return None
        data = result.data or []
        if data:
            return data[0]
    return None

def refresh_vector_title_context(
    deps: DocumentParseDeps,
    *, device_uuid: str, doc_id: str, old_title: str, new_title: str
) -> None:
    """Swap old->new title in stored chunk ``section_title`` + ``content``, reusing embeddings.

    The title is baked into each chunk's ``section_title`` metadata and into the
    leading line of the chunk ``content`` (the `# title` section-context prefix),
    both of which surface in inline RAG / 联想 snippets. We refresh just those
    stored fields and pass the EXISTING embeddings back unchanged, so there is no
    re-embedding (zero quota) and no risk of the default embedding function
    recomputing wrong-dimension vectors. Best-effort: a vector-store hiccup must
    not fail the rename (Supabase title is already updated, and the client still
    resolves its displayed title from the documents cache).
    """
    if not old_title:
        return
    try:
        collection = deps.get_or_create_collection()
        existing = collection.get(
            where={"$and": [{"device_uuid": device_uuid}, {"doc_id": doc_id}]},
            include=["embeddings", "documents", "metadatas"],
        )
        # Chroma returns embeddings as a numpy array; never apply truthiness/`or []`
        # to it (ambiguous for >1 element). Normalize each field via an explicit
        # None check, and emit plain float lists back to update().
        ids = existing.get("ids")
        embeddings = existing.get("embeddings")
        documents = existing.get("documents")
        metadatas = existing.get("metadatas")
        ids = list(ids) if ids is not None else []
        embeddings = list(embeddings) if embeddings is not None else []
        documents = list(documents) if documents is not None else []
        metadatas = list(metadatas) if metadatas is not None else []

        upd_ids: list[str] = []
        upd_embeddings: list = []
        upd_documents: list[str] = []
        upd_metadatas: list[dict] = []
        for idx, chunk_id in enumerate(ids):
            if idx >= len(embeddings):
                break  # cannot safely update content without its embedding; skip refresh
            metadata = metadatas[idx] if idx < len(metadatas) and isinstance(metadatas[idx], dict) else {}
            if metadata.get("content_type") == "handwritten_index_card":
                continue
            old_section = str(metadata.get("section_title", "") or "")
            new_section = deps.rename_section_title(old_section, old_title, new_title)
            if new_section == old_section:
                continue  # this chunk does not carry the doc title
            content = str(documents[idx] if idx < len(documents) else "")
            new_content = (
                new_section + content[len(old_section):]
                if content.startswith(old_section + "\n")
                else content
            )
            upd_ids.append(str(chunk_id))
            upd_embeddings.append([float(value) for value in embeddings[idx]])
            upd_documents.append(new_content)
            upd_metadatas.append({**metadata, "section_title": new_section})

        if upd_ids:
            collection.update(
                ids=upd_ids,
                embeddings=upd_embeddings,
                documents=upd_documents,
                metadatas=upd_metadatas,
            )
            deps.clear_inline_rag_cache(device_uuid=device_uuid)
            deps.logger.info(
                "Refreshed vector title context: doc_id=%s chunks=%s (no re-embed)",
                doc_id,
                len(upd_ids),
            )
    except Exception:
        deps.logger.exception("Vector title-context refresh failed: doc_id=%s", doc_id)

def document_accepts_vectors(deps: DocumentParseDeps, *, device_uuid: str, doc_id: str) -> bool:
    client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
    result = (
        client.table("documents")
        .select("id, parse_status")
        .eq("id", doc_id)
        .eq("device_uuid", device_uuid)
        .limit(1)
        .execute()
    )
    rows = result.data or []
    return bool(rows) and str(rows[0].get("parse_status") or "") != "deleting"

def current_document_title(deps: DocumentParseDeps, *, device_uuid: str, doc_id: str) -> str:
    client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
    result = (
        client.table("documents")
        .select("title")
        .eq("id", doc_id)
        .eq("device_uuid", device_uuid)
        .limit(1)
        .execute()
    )
    rows = result.data or []
    return str(rows[0].get("title") or "").strip() if rows else ""

def chunk_and_store_with_retry(
    deps: DocumentParseDeps,
    *,
    markdown_text: str,
    device_uuid: str,
    doc_id: str,
    source_url: str = "",
    image_assets: list[dict] | None = None,
    block_anchors: list[ParsedBlockAnchor] | None = None,
) -> dict[str, int | str]:
    last_error: Exception | None = None
    for attempt in range(1, deps.document_vectorize_max_attempts + 1):
        vectors_written = False
        try:
            if not deps.document_accepts_vectors(device_uuid=device_uuid, doc_id=doc_id):
                raise RuntimeError("Document was deleted before vectorization")
            try:
                title_before = deps.current_document_title(device_uuid=device_uuid, doc_id=doc_id)
            except Exception:
                title_before = ""
            chunk_kwargs: dict[str, Any] = {
                "markdown_text": markdown_text,
                "device_uuid": device_uuid,
                "doc_id": doc_id,
                "source_url": source_url,
                "image_assets": image_assets,
                "block_anchors": block_anchors,
            }
            scoped = None
            try:
                scoped = deps.scoped_client(deps.get_supabase_client(), device_uuid)
            except Exception:
                scoped = None
            try:
                if scoped is not None:
                    result = deps.chunk_and_store(**chunk_kwargs, client=scoped)
                else:
                    result = deps.chunk_and_store(**chunk_kwargs)
            except TypeError as exc:
                if "unexpected keyword argument 'client'" not in str(exc):
                    raise
                result = deps.chunk_and_store(**chunk_kwargs)
            vectors_written = True
            if not deps.document_accepts_vectors(device_uuid=device_uuid, doc_id=doc_id):
                deps.delete_document_vectors(device_uuid=device_uuid, doc_id=doc_id)
                raise RuntimeError("Document was deleted during vectorization")
            if title_before:
                title_after = deps.current_document_title(device_uuid=device_uuid, doc_id=doc_id)
                if title_after and title_after != title_before:
                    deps.refresh_vector_title_context(
                        device_uuid=device_uuid, doc_id=doc_id,
                        old_title=title_before, new_title=title_after,
                    )
            return result
        except Exception as exc:
            last_error = exc
            if attempt >= deps.document_vectorize_max_attempts:
                break
            deps.logger.warning(
                "Document vectorization attempt failed; retrying once: doc_id=%s attempt=%s/%s error=%s",
                doc_id,
                attempt,
                deps.document_vectorize_max_attempts,
                exc,
            )
        finally:
            if vectors_written:
                deps.clear_inline_rag_cache(device_uuid=device_uuid)
    assert last_error is not None
    raise last_error

def vectorize_document_content(
    deps: DocumentParseDeps,
    *,
    markdown_text: str,
    device_uuid: str,
    doc_id: str,
    source_url: str = "",
    image_assets: list[dict] | None = None,
    block_anchors: list[ParsedBlockAnchor] | None = None,
) -> dict[str, int | str] | None:
    if not markdown_text.strip():
        deps.logger.info("Skip vectorization for empty document: doc_id=%s", doc_id)
        return None
    try:
        result = deps.chunk_and_store_with_retry(
            markdown_text=markdown_text,
            device_uuid=device_uuid,
            doc_id=doc_id,
            source_url=source_url,
            image_assets=image_assets,
            block_anchors=block_anchors,
        )
        deps.logger.info(
            "Document vectorization completed: doc_id=%s chunk_count=%s collection_count=%s",
            doc_id,
            result["chunk_count"],
            result["collection_count"],
        )
        return result
    except Exception:
        deps.logger.exception("Document vectorization failed: doc_id=%s", doc_id)
        return None

def revectorize_document_sync(
    deps: DocumentParseDeps,
    doc_id: UUID,
    device_uuid: str,
    enqueue: bool,
    client=None,
    payload: DocumentRevectorizeRequest | None = None,
) -> DocumentRevectorizeResponse:
    try:
        if client is None:
            client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        result = deps.select_with_source_columns(
            lambda fields: deps.fetch_document(client, device_uuid, doc_id, fields),
            "id, title, raw_content, source_url, document_type, parse_status, image_assets, source_file_name, quality_status",
            extra=", ".join((*deps.index_columns, "parser_provider", "structured_blocks_meta")),
        )
        docs = result.data or []
        if not docs:
            raise HTTPException(status_code=404, detail="Document not found")

        doc = docs[0]
        parse_status = str(doc.get("parse_status") or "").strip()
        if parse_status == "degraded" or doc.get("quality_status") == "degraded":
            raise HTTPException(status_code=409, detail="Degraded web documents cannot be revectorized")
        if parse_status != "ready":
            raise HTTPException(
                status_code=409,
                detail="Only ready documents can be revectorized",
            )

        raw_content = str(doc.get("raw_content") or "").strip()
        title = str(doc.get("title") or "").strip()
        if not raw_content:
            raise HTTPException(status_code=400, detail="Document content is empty")

        document_type = str(doc.get("document_type") or "").strip()
        source_url = str(doc.get("source_url") or "").strip()
        markdown_text = raw_content or title
        if document_type in ("link", "arxiv_html"):
            quality = deps.inspect_web_markdown(markdown_text, source_url)
            if quality.is_degraded:
                raise HTTPException(
                    status_code=409,
                    detail="Degraded web documents cannot be revectorized",
                )
        else:
            markdown_text = deps.build_vector_markdown(title, raw_content)

        assessment = deps.evaluate_indexability(
            document_type=document_type, parse_status=parse_status, quality_status=doc.get("quality_status"),
            raw_content=raw_content, source_file_name=doc.get("source_file_name"),
            parser_provider=doc.get("parser_provider"), image_assets=doc.get("image_assets"),
        )
        persisted = doc.get("indexability_level")
        level = persisted if persisted in deps.levels else assessment.level
        overridden = bool(doc.get("indexability_override"))
        if level == "blocked" and not overridden:
            req = payload or DocumentRevectorizeRequest()
            if not ((req.force_index or req.indexability_override) and req.confirm_low_confidence):
                raise HTTPException(
                    status_code=409,
                    detail="Blocked document requires secondary confirmation (force_index + confirm_low_confidence) "
                           "because low-confidence OCR may pollute RAG",
                )
            overridden = True
            if not deps.persist_indexability(client, doc_id, level, overridden) and enqueue:
                raise HTTPException(503, "Unable to persist indexability override for queued revectorization")
        response_fields = {"doc_id": doc_id, "indexability_level": level, "indexability_override": overridden}
        if enqueue:
            job_type = "document_vectorize"
            resource_id = str(doc_id)
            # Multi-process deployments should also add a PostgreSQL partial
            # unique index on (device_uuid, job_type, resource_id) WHERE status IN
            # ('pending', 'processing'); this lock only closes the in-process race.
            with deps.get_background_enqueue_lock(device_uuid, job_type, resource_id):
                existing = (
                    client.table(deps.background_jobs_table).select("id")
                    .eq("device_uuid", device_uuid).eq("job_type", job_type)
                    .eq("resource_id", resource_id).in_("status", ["pending", "processing"])
                    .limit(1).execute().data
                )
                if existing:
                    job_id = existing[0]["id"]
                else:
                    try:
                        job_id = deps.create_background_job(
                            client=client, device_uuid=device_uuid, job_type=job_type,
                            resource_id=resource_id, metadata={"doc_id": resource_id, "source": "revectorize"},
                        )
                    except Exception as enqueue_exc:
                        err_text = str(enqueue_exc)
                        if "23505" not in err_text and "idx_background_jobs_one_active_resource" not in err_text:
                            raise
                        raced = (
                            client.table(deps.background_jobs_table).select("id")
                            .eq("device_uuid", device_uuid).eq("job_type", job_type)
                            .eq("resource_id", resource_id).in_("status", ["pending", "processing"])
                            .limit(1).execute().data
                        )
                        if not raced:
                            raise
                        job_id = raced[0]["id"]
            if not job_id:
                raise HTTPException(status_code=503, detail="Unable to queue vectorization")
            return DocumentRevectorizeResponse(**response_fields, rag_status="pending", job_id=str(job_id))

        vector_result = deps.vectorize_document_content(
            markdown_text=markdown_text,
            device_uuid=device_uuid,
            doc_id=str(doc_id),
            source_url=source_url,
            image_assets=doc.get("image_assets") if isinstance(doc.get("image_assets"), list) else None,
            block_anchors=deps.stored_block_anchors(doc.get("structured_blocks_meta")),
        )
        if not vector_result:
            return DocumentRevectorizeResponse(
                **response_fields,
                rag_status="failed",
                rag_error_code="unknown",
                rag_error_message="文档可读，但重新向量化失败",
            )
        return DocumentRevectorizeResponse(
            **response_fields,
            rag_status="ready",
            vector_chunk_count=int(vector_result["chunk_count"]),
            vector_collection_count=int(vector_result["collection_count"]),
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise deps.internal_error(exc, label="Revectorize document failed") from exc

def update_document_title_sync(
    deps: DocumentParseDeps,
    doc_id: UUID,
    payload: DocumentTitleUpdateRequest,
    device_uuid: str,
) -> DocumentTitleUpdateResponse:
    new_title = payload.title.strip()
    if not new_title:
        raise HTTPException(status_code=400, detail="Document title cannot be empty")

    try:
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        result = (
            client.table("documents")
            .select("id, title")
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        docs = result.data or []
        if not docs:
            raise HTTPException(status_code=404, detail="Document not found")

        old_title = str(docs[0].get("title") or "").strip()
        if new_title == old_title:
            return DocumentTitleUpdateResponse(
                doc_id=doc_id,
                title=new_title,
                vector_followup="skipped_unchanged",
            )

        (
            client.table("documents")
            .update({"title": new_title})
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )

        deps.refresh_vector_title_context(
            device_uuid=device_uuid,
            doc_id=str(doc_id),
            old_title=old_title,
            new_title=new_title,
        )
        deps.clear_inline_rag_cache(device_uuid=device_uuid)

        return DocumentTitleUpdateResponse(
            doc_id=doc_id,
            title=new_title,
            vector_followup="title_synced",
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise deps.internal_error(exc, label="Update document title failed") from exc
