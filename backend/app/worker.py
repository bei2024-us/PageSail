"""Run with python -m app.worker. Only revectorization has a queue-only producer."""

import argparse
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import datetime, timezone
import logging
import signal
from threading import Event, Lock
from uuid import UUID, uuid4

from app.core.config import settings
from app.core.db import get_supabase_client
from app.core.scoped_db import scoped_client
from app.services.background_job_service import (
    BACKGROUND_JOBS_TABLE, claim_next_pending_jobs, heartbeat_background_job,
    reap_stale_processing_jobs, schedule_background_job_retry_or_fail,
)

logger = logging.getLogger(__name__)


def _vectorize(client, job):
    from app.api.v1.documents import _revectorize_document_sync

    result = _revectorize_document_sync(
        UUID(job["resource_id"]), job["device_uuid"], enqueue=False, client=client,
    )
    if result.rag_status != "ready":
        raise RuntimeError("Vectorization failed")


def _resource(client, table, resource_id, columns):
    rows = client.table(table).select(columns).eq("id", resource_id).limit(1).execute().data
    if not rows:
        raise LookupError("Job resource missing")
    return rows[0]


def _parse(client, job):
    # Upload tasks delete their process-local file. Never open a path supplied by metadata.
    doc = _resource(client, "documents", job["resource_id"], "parse_status")
    if doc["parse_status"] not in ("ready", "degraded"):
        raise NotImplementedError("document_parse requires a durable upload source")


def _audio(client, job):
    from app.api.v1 import documents, mind_sync

    if job["job_type"] == "mind_sync":
        table, generate = "mind_sync_archives", mind_sync._generate_audio_and_update_archive
    else:
        table, generate = "document_podcasts", documents._generate_audio_and_update_document_podcast
    resource_id = job["resource_id"]
    row = _resource(client, table, resource_id, "status,script_text")
    if row["status"] == "ready":
        return
    if row["status"] not in ("pending", "failed") or not row.get("script_text"):
        raise ValueError("Audio resource cannot be replayed")
    meta = job.get("metadata") or {}
    # Inline helpers catch exceptions and update the domain row themselves. Keep
    # queue ownership here and verify their result before acknowledging success.
    generate(resource_id, job["device_uuid"], row["script_text"], meta.get("tts_voice"),
             meta.get("speech_rate"), background_job_id=None, hosts=meta.get("hosts"))
    if _resource(client, table, resource_id, "status")["status"] != "ready":
        raise RuntimeError("Audio generation failed")


class JobWorker:
    def __init__(self, client, worker_id=None, *, job_types=None, poll_interval=None,
                 max_concurrent_per_device=None):
        self.client = client
        self.worker_id = worker_id or str(uuid4())
        self.job_types = job_types
        self.poll_interval = settings.worker_poll_interval_sec if poll_interval is None else poll_interval
        self.max_concurrent_per_device = (settings.worker_max_concurrent_per_device
                                          if max_concurrent_per_device is None else max_concurrent_per_device)
        self.handlers = {"document_vectorize": _vectorize, "document_parse": _parse,
                         "document_podcast": _audio, "mind_sync": _audio}
        self.stop = Event()

    def register_handler(self, job_type, handler):
        """Register a synchronous handler accepting keyword arguments client and job."""
        self.handlers[job_type] = handler

    def _heartbeat(self, job, now):
        return heartbeat_background_job(
            client=self.client, job_id=job["id"], device_uuid=job["device_uuid"],
            worker_id=self.worker_id, now=now, attempt_count=job.get("attempt_count"),
        )

    def _execute(self, job, now, ownership_lost: Event | None = None):
        device = job["device_uuid"]
        client = scoped_client(self.client, device)
        ownership_lost = ownership_lost or Event()
        if not self._heartbeat(job, now):
            ownership_lost.set()
            logger.warning("Lost ownership before starting job %s", job["id"])
            return
        try:
            handler = self.handlers.get(job["job_type"])
            if handler is None:
                raise NotImplementedError("Unsupported job type")
            handler(client=client, job=dict(job))
            if ownership_lost.is_set():
                logger.warning("Lost ownership while running job %s; skipping completion", job["id"])
                return
        except Exception as exc:
            if ownership_lost.is_set():
                logger.warning("Lost ownership while failing job %s; skipping failure update", job["id"])
                return
            unsupported = isinstance(exc, NotImplementedError)
            code = "unsupported_job_type" if unsupported else "handler_failed"
            outcome = schedule_background_job_retry_or_fail(
                client=client, job_id=job["id"], device_uuid=device,
                attempt_count=job["attempt_count"],
                max_attempts=job["attempt_count"] if unsupported else job.get("max_attempts", 3),
                error_code=code, error_message="Unsupported job type or input" if unsupported else "Job handler failed",
                base_backoff_sec=settings.worker_retry_base_backoff_sec, now=now,
                expected_row={"worker_id": self.worker_id, "attempt_count": job["attempt_count"]},
            )
            logger.warning("Job %s: %s (%s)", job["id"], code, outcome)
            return
        stamp = (now or datetime.now(timezone.utc)).isoformat()
        (client.table(BACKGROUND_JOBS_TABLE).update({
            "status": "ready", "worker_id": None, "completed_at": stamp, "updated_at": stamp,
            "heartbeat_at": stamp, "error_code": None, "error_message": None,
        }).eq("id", job["id"]).eq("worker_id", self.worker_id).eq("status", "processing")
            .eq("attempt_count", job["attempt_count"]).execute())

    def run_once(self, now=None):
        reap_stale_processing_jobs(
            client=self.client, stale_minutes=settings.worker_stale_lock_minutes,
            base_backoff_sec=settings.worker_retry_base_backoff_sec, now=now, job_types=self.job_types,
        )
        jobs = claim_next_pending_jobs(
            client=self.client, worker_id=self.worker_id, job_types=self.job_types,
            max_concurrent_per_device=self.max_concurrent_per_device, now=now,
        )
        if not jobs:
            return 0
        # A queue write failure in one job must not stop renewal for its siblings.
        failed = False
        ownership_lost: dict[str, Event] = {str(job["id"]): Event() for job in jobs}
        ownership_lost_guard = Lock()
        with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
            running = {
                pool.submit(self._execute, job, now, ownership_lost[str(job["id"])]): job
                for job in jobs
            }
            while running:
                done, _ = wait(running, timeout=settings.worker_heartbeat_interval_sec, return_when=FIRST_COMPLETED)
                for future in done:
                    job = running.pop(future)
                    if future.exception() is not None:
                        failed = True
                        logger.error("Queue update failed for job %s", job["id"])
                for job in running.values():
                    try:
                        renewed = self._heartbeat(job, now)
                        if not renewed:
                            with ownership_lost_guard:
                                ownership_lost[str(job["id"])].set()
                            logger.warning("Lost ownership while renewing job %s", job["id"])
                    except Exception:
                        logger.warning("Heartbeat unavailable for job %s", job["id"])
        if failed:
            raise RuntimeError("Worker batch encountered queue errors")
        return len(jobs)

    def run_forever(self):
        def shutdown(*_):
            self.stop.set()

        previous = {sig: signal.signal(sig, shutdown) for sig in (signal.SIGINT, signal.SIGTERM)}
        try:
            while not self.stop.is_set():
                try:
                    self.run_once()
                except Exception as exc:
                    logger.error("Worker batch failed: %s", type(exc).__name__)
                self.stop.wait(self.poll_interval)
        finally:
            for sig, handler in previous.items():
                signal.signal(sig, handler)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--poll-interval", type=float)
    parser.add_argument("--worker-id")
    parser.add_argument("--job-types", default="document_vectorize",
                        help="Comma-separated types; disable inline producers before replaying legacy jobs")
    parser.add_argument("--max-concurrent-per-device", type=int)
    args = parser.parse_args()
    types = [name.strip() for name in args.job_types.split(",") if name.strip()]
    if not types:
        parser.error("--job-types requires at least one type")
    worker = JobWorker(get_supabase_client(), args.worker_id, job_types=types,
                       poll_interval=args.poll_interval, max_concurrent_per_device=args.max_concurrent_per_device)
    if args.once:
        worker.run_once()
    else:
        worker.run_forever()


if __name__ == "__main__":
    main()
