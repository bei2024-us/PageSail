"""Bounded executor for FastAPI background work."""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
import functools
from threading import Lock
from typing import Any, Callable

from fastapi import BackgroundTasks


_executor: ThreadPoolExecutor | None = None
_executor_lock = Lock()


def _get_background_executor() -> ThreadPoolExecutor:
    global _executor
    if _executor is None:
        with _executor_lock:
            if _executor is None:
                _executor = ThreadPoolExecutor(max_workers=8, thread_name_prefix="pagesail-bg")
    return _executor


async def _run_on_background_executor(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        _get_background_executor(),
        functools.partial(fn, *args, **kwargs),
    )


def schedule_background_task(
    background_tasks: BackgroundTasks,
    fn: Callable[..., Any],
    *args: Any,
    **kwargs: Any,
) -> None:
    background_tasks.add_task(_run_on_background_executor, fn, *args, **kwargs)
