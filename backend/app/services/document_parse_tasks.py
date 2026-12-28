"""Background task runners for document, markdown, and voice-note parsing."""

from __future__ import annotations

from datetime import timezone
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import UUID

from app.services.document_task_store import _sanitize_task_error
from app.services.pdf_text_repair_service import repair_pdf_replacement_chars

if TYPE_CHECKING:
    from app.services.document_parse_service import DocumentParseDeps


def run_voice_note_task(
    deps: DocumentParseDeps,
    *,
    doc_id: str,
    device_uuid: str,
    title: str,
    original_name: str,
    safe_duration: int,
    trimmed_note: str,
    local_path: str,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    path = deps.path(local_path)
    client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
    deps.mark_background_job_processing(
        client=client,
        device_uuid=device_uuid,
        job_id=background_job_id,
        job_type=deps.background_job_document_parse,
        resource_id=doc_id,
    )
    audio_url: str | None = None
    persisted = False
    try:
        audio_url = deps.upload_file(
            path,
            f"voice-notes/{device_uuid}/{deps.datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}-"
            f"{deps.uuid_lib.uuid4().hex[:12]}{path.suffix.lower() or '.webm'}",
        )
        transcript_text: str | None = None
        summary_text: str | None = None
        try:
            transcript_text = deps.transcribe_voice_note(audio_path=path)
        except Exception as exc:
            deps.logger.warning("Voice note ASR failed, fallback to metadata-only content: %s", exc)

        if transcript_text:
            try:
                summary_text = deps.summarize_voice_note_transcript(transcript_text)
            except Exception as exc:
                deps.logger.warning("Voice note summary failed, fallback without AI summary: %s", exc)

        raw_content = deps.build_voice_note_raw_content(
            duration_sec=safe_duration,
            audio_url=audio_url,
            transcript_text=transcript_text,
            summary_text=summary_text,
            note=trimmed_note or None,
        )

        deps.update_document_after_parse(
            client=client,
            doc_id=doc_id,
            device_uuid=device_uuid,
            title=title,
            raw_content=raw_content,
            source_url=None,
            document_type="voice_note",
            parse_status="ready",
            source_file_name=original_name,
            indexability_level="caution",
        )
        persisted = True
        if not deps.document_accepts_vectors(device_uuid=device_uuid, doc_id=doc_id):
            deps.delete_document_source_objects(
                client=client,
                device_uuid=device_uuid,
                document={"id": doc_id, "document_type": "voice_note", "raw_content": raw_content},
            )
            raise RuntimeError("Voice note was deleted during processing")
        vector_result = deps.vectorize_document_content(
            markdown_text=raw_content,
            device_uuid=device_uuid,
            doc_id=doc_id,
            source_url=f"local://voice-notes/{original_name}",
        )
        rag_status = "ready" if vector_result else "failed"
        deps.mark_background_job_ready(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=deps.background_job_document_parse,
            resource_id=doc_id,
            metadata={
                "source_file_name": original_name,
                "provider": "voice_note",
                "rag_status": rag_status,
                "vector_chunk_count": int(vector_result["chunk_count"]) if vector_result else None,
                "audio_url": audio_url,
            },
        )
    except Exception as exc:
        if audio_url and not persisted:
            try:
                deps.delete_or_queue_public_object(
                    client=client, device_uuid=device_uuid, object_url=audio_url,
                    allowed_prefix=f"voice-notes/{device_uuid}/", source_type="voice_note", source_id=doc_id,
                )
            except Exception:
                deps.logger.warning("Could not clean up unpersisted voice note: doc_id=%s", doc_id)
        deps.mark_document_parse_error(client=client, doc_id=doc_id, device_uuid=device_uuid)
        deps.mark_background_job_failed(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=deps.background_job_document_parse,
            resource_id=doc_id,
            error_code="VOICE_NOTE_FAILED",
            error_message=str(exc).strip()[:500] or "Voice note processing failed",
        )
        deps.logger.exception("Voice note async processing failed: doc_id=%s", doc_id)
    finally:
        try:
            if path.exists():
                path.unlink()
        except OSError:
            deps.logger.warning("Failed to remove temporary voice note file: %s", path)

def run_document_parse_task(
    deps: DocumentParseDeps,
    *,
    task_id: str,
    doc_id: str,
    device_uuid: str,
    local_path: str,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
    force_index: bool = False,
) -> None:
    path = deps.path(local_path)
    deps.update_upload_task(task_id, status="processing")
    deps.mark_background_job_processing(
        client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
        device_uuid=device_uuid,
        job_id=background_job_id,
        job_type=deps.background_job_document_parse,
        resource_id=doc_id,
    )
    try:
        deps.set_document_parse_status(
            client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
            doc_id=doc_id,
            device_uuid=device_uuid,
            parse_status="processing",
        )
    except Exception:
        deps.logger.exception("Failed to mark document parse_status=processing: doc_id=%s", doc_id)
    try:
        task_snapshot = deps.get_upload_task(task_id) or {}
        source_file_name = task_snapshot.get("source_file_name", path.name)
        document_type = deps.infer_document_type(str(source_file_name))
        is_scanned_pdf = document_type == "pdf" and deps.detect_scanned_pdf(path)
        parsed = deps.parse_with_provider(
            path, is_scanned_or_image=(document_type == "image" or is_scanned_pdf), data_id=doc_id,
            mineru_parse_fn=deps.parse_local_document, keep_zip=True,
        )
        normalized_markdown = deps.normalize_mineru_markdown(parsed.markdown_text)
        if document_type == "pdf" and "\ufffd" in normalized_markdown:
            normalized_markdown = repair_pdf_replacement_chars(normalized_markdown, path)
        block_anchors = parsed.block_anchors
        blocks_meta = [anchor.to_dict() for anchor in block_anchors]
        provider_ids = {"provider": parsed.provider, "provider_task_id": parsed.provider_task_id,
                        "provider_batch_id": parsed.provider_batch_id}
        image_assets_metadata: list[dict] = []
        if parsed.provider == "mineru" and parsed.raw_task_result is not None:
            try:
                image_upload_result = deps.upload_image_assets_from_task_result(
                    parsed.raw_task_result, device_uuid=device_uuid,
                )
                normalized_markdown = deps.rewrite_markdown_image_urls(
                    normalized_markdown,
                    image_upload_result.uploaded_assets,
                )
                image_assets_metadata = [
                    {
                        "index": asset.index,
                        "page_index": asset.page_index,
                        "relative_path": asset.relative_path,
                        "image_url": asset.public_url,
                        "caption": asset.caption,
                        "footnote": asset.footnote,
                        "bbox": asset.bbox,
                    }
                    for asset in image_upload_result.uploaded_assets
                ]
            except Exception as image_exc:
                deps.logger.warning(
                    "MinerU image asset upload skipped: task_id=%s doc_id=%s reason=%s",
                    task_id,
                    doc_id,
                    image_exc,
                )
        title = deps.extract_title_from_markdown(
            normalized_markdown,
            fallback_title=deps.normalize_uploaded_title(str(source_file_name)),
        )
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        assessment = deps.evaluate_indexability(
            parser_provider=parsed.provider, is_scanned_pdf=is_scanned_pdf,
            document_type=document_type, parse_status="ready", raw_content=normalized_markdown,
            source_file_name=str(source_file_name), image_assets=image_assets_metadata,
        )
        deps.update_document_after_parse(
            client=client,
            doc_id=doc_id,
            device_uuid=device_uuid,
            title=title,
            raw_content=normalized_markdown,
            source_url=f"local://uploaded/{source_file_name}",
            document_type=document_type,
            parse_status="ready",
            source_file_name=str(source_file_name),
            image_assets=image_assets_metadata,
            indexability_level=assessment.level,
            indexability_override=force_index and assessment.level == "blocked",
        )
        if not deps.document_accepts_vectors(device_uuid=device_uuid, doc_id=doc_id):
            deps.delete_document_source_objects(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                document={"id": doc_id, "image_assets": image_assets_metadata},
            )
            raise RuntimeError("Document was deleted during parsing")
        try:
            client.table("documents").update({
                "parser_provider": parsed.provider, "structured_blocks_meta": blocks_meta,
            }).eq("id", doc_id).execute()
        except Exception as exc:
            if not deps.missing_source_columns(exc):
                deps.logger.warning("Could not persist parser metadata: doc_id=%s", doc_id)
        if deps.should_skip_vectorization(assessment, indexability_override=force_index):
            deps.update_upload_task(task_id, status="ready", rag_status="skipped", error_message=None, **provider_ids)
            deps.mark_background_job_ready(
                client=client, device_uuid=device_uuid, job_id=background_job_id,
                job_type=deps.background_job_document_parse, resource_id=doc_id,
                metadata={
                    **provider_ids, "source_file_name": source_file_name,
                    "rag_status": "skipped", "indexability_level": assessment.level,
                    "indexability_reason_code": assessment.reason_code,
                },
            )
            return
        deps.update_upload_task(task_id, rag_status="processing")
        try:
            vector_result = deps.chunk_and_store_with_retry(
                markdown_text=normalized_markdown,
                device_uuid=device_uuid,
                doc_id=doc_id,
                source_url=f"local://uploaded/{source_file_name}",
                image_assets=image_assets_metadata,
                block_anchors=block_anchors,
            )
            deps.update_upload_task(
                task_id,
                rag_status="ready",
                vector_chunk_count=int(vector_result["chunk_count"]),
                vector_collection_count=int(vector_result["collection_count"]),
                error_message=None,
            )
            deps.mark_background_job_ready(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                job_id=background_job_id,
                job_type=deps.background_job_document_parse,
                resource_id=doc_id,
                metadata={
                    "source_file_name": source_file_name,
                    **provider_ids,
                    "rag_status": "ready",
                    "vector_chunk_count": int(vector_result["chunk_count"]),
                    "vector_collection_count": int(vector_result["collection_count"]),
                },
            )
            deps.logger.info(
                "Document upload vectorization completed: task_id=%s doc_id=%s chunk_count=%s collection_count=%s image_ref_count=%s",
                task_id,
                doc_id,
                vector_result["chunk_count"],
                vector_result["collection_count"],
                len(image_assets_metadata),
            )
        except Exception as vector_exc:
            vector_message = _sanitize_task_error(vector_exc, fallback="Vectorization failed")
            deps.update_upload_task(
                task_id,
                rag_status="failed",
                error_message=vector_message,
            )
            deps.mark_background_job_ready(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                job_id=background_job_id,
                job_type=deps.background_job_document_parse,
                resource_id=doc_id,
                metadata={
                    "source_file_name": source_file_name,
                    **provider_ids,
                    "rag_status": "failed",
                    "error_message": vector_message,
                },
            )
            deps.logger.exception("Document upload vectorization failed: task_id=%s doc_id=%s", task_id, doc_id)
        deps.update_upload_task(
            task_id,
            status="ready",
            **provider_ids,
        )
        deps.logger.info(
            "Document upload parse completed: task_id=%s doc_id=%s batch_id=%s provider_task_id=%s markdown_chars=%s",
            task_id,
            doc_id,
            parsed.provider_batch_id,
            parsed.provider_task_id,
            len(normalized_markdown),
        )
    except Exception as exc:
        message = _sanitize_task_error(exc, fallback="MinerU parse failed")
        try:
            deps.mark_document_parse_error(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                doc_id=doc_id,
                device_uuid=device_uuid,
            )
        except Exception:
            deps.logger.exception("Failed to mark document parse_status=error: doc_id=%s", doc_id)
        deps.update_upload_task(task_id, status="failed", error_message=message)
        deps.mark_background_job_failed(
            client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=deps.background_job_document_parse,
            resource_id=doc_id,
            error_code="DOCUMENT_PARSE_FAILED",
            error_message=message,
        )
        deps.logger.exception("Document upload parse failed: task_id=%s doc_id=%s", task_id, doc_id)
    finally:
        raw_task_result = getattr(locals().get("parsed"), "raw_task_result", None)
        cleanup = getattr(raw_task_result, "cleanup_cached_zip", None)
        if cleanup is not None:
            cleanup()
        path.unlink(missing_ok=True)

def run_markdown_upload_task(
    deps: DocumentParseDeps,
    *,
    task_id: str,
    doc_id: str,
    device_uuid: str,
    local_path: str,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    path = deps.path(local_path)
    deps.update_upload_task(task_id, status="processing", rag_status="processing")
    deps.mark_background_job_processing(
        client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
        device_uuid=device_uuid,
        job_id=background_job_id,
        job_type=deps.background_job_document_parse,
        resource_id=doc_id,
    )
    try:
        deps.set_document_parse_status(
            client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
            doc_id=doc_id,
            device_uuid=device_uuid,
            parse_status="processing",
        )
    except Exception:
        deps.logger.exception("Failed to mark markdown parse_status=processing: doc_id=%s", doc_id)
    try:
        task_snapshot = deps.get_upload_task(task_id) or {}
        source_file_name = str(task_snapshot.get("source_file_name", path.name))
        markdown_text = path.read_text(encoding="utf-8-sig")
        normalized_markdown = deps.normalize_mineru_markdown(markdown_text)
        title = deps.extract_title_from_markdown(
            normalized_markdown,
            fallback_title=deps.normalize_uploaded_title(source_file_name),
        )
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        deps.update_document_after_parse(
            client=client,
            doc_id=doc_id,
            device_uuid=device_uuid,
            title=title,
            raw_content=normalized_markdown,
            source_url=f"local://uploaded/{source_file_name}",
            document_type="markdown",
            parse_status="ready",
            source_file_name=source_file_name,
            image_assets=[],
            indexability_level="recommended",
        )
        vector_result = deps.vectorize_document_content(
            markdown_text=normalized_markdown,
            device_uuid=device_uuid,
            doc_id=doc_id,
            source_url=f"local://uploaded/{source_file_name}",
        )
        if vector_result:
            deps.update_upload_task(
                task_id,
                rag_status="ready",
                vector_chunk_count=int(vector_result["chunk_count"]),
                vector_collection_count=int(vector_result["collection_count"]),
                error_message=None,
            )
            deps.mark_background_job_ready(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                job_id=background_job_id,
                job_type=deps.background_job_document_parse,
                resource_id=doc_id,
                metadata={
                    "source_file_name": source_file_name,
                    "provider": deps.markdown_upload_provider,
                    "rag_status": "ready",
                    "vector_chunk_count": int(vector_result["chunk_count"]),
                    "vector_collection_count": int(vector_result["collection_count"]),
                },
            )
        else:
            deps.update_upload_task(
                task_id,
                rag_status="failed",
                error_message="Markdown vectorization failed",
            )
            deps.mark_background_job_ready(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                job_id=background_job_id,
                job_type=deps.background_job_document_parse,
                resource_id=doc_id,
                metadata={
                    "source_file_name": source_file_name,
                    "provider": deps.markdown_upload_provider,
                    "rag_status": "failed",
                    "error_message": "Markdown vectorization failed",
                },
            )
        deps.update_upload_task(task_id, status="ready")
        deps.logger.info(
            "Markdown upload completed: task_id=%s doc_id=%s markdown_chars=%s",
            task_id,
            doc_id,
            len(normalized_markdown),
        )
    except UnicodeDecodeError:
        message = "Markdown file must be UTF-8 encoded"
        try:
            deps.mark_document_parse_error(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                doc_id=doc_id,
                device_uuid=device_uuid,
            )
        except Exception:
            deps.logger.exception("Failed to mark markdown parse_status=error: doc_id=%s", doc_id)
        deps.update_upload_task(task_id, status="failed", rag_status="failed", error_message=message)
        deps.mark_background_job_failed(
            client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=deps.background_job_document_parse,
            resource_id=doc_id,
            error_code="MARKDOWN_DECODE_FAILED",
            error_message=message,
        )
        deps.logger.exception("Markdown upload decode failed: task_id=%s doc_id=%s", task_id, doc_id)
    except Exception as exc:
        message = str(exc).strip()[:500] or "Markdown upload failed"
        try:
            deps.mark_document_parse_error(
                client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
                doc_id=doc_id,
                device_uuid=device_uuid,
            )
        except Exception:
            deps.logger.exception("Failed to mark markdown parse_status=error: doc_id=%s", doc_id)
        deps.update_upload_task(task_id, status="failed", rag_status="failed", error_message=message)
        deps.mark_background_job_failed(
            client=deps.scoped_client(deps.get_supabase_client(), device_uuid),
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=deps.background_job_document_parse,
            resource_id=doc_id,
            error_code="MARKDOWN_UPLOAD_FAILED",
            error_message=message,
        )
        deps.logger.exception("Markdown upload failed: task_id=%s doc_id=%s", task_id, doc_id)
    finally:
        path.unlink(missing_ok=True)
