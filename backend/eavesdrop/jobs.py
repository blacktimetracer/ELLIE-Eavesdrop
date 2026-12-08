"""Tiny background job registry. The panel polls /jobs/<id> for progress."""

from __future__ import annotations

import logging
import threading
import time
import traceback
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable

log = logging.getLogger("eavesdrop.jobs")


class Cancelled(Exception):
    """Raised inside a job when the panel asked to stop it."""


@dataclass
class Job:
    kind: str
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    state: str = "queued"  # queued | running | done | error | cancelled
    progress: float = 0.0
    message: str = ""
    result: Any = None
    error: str | None = None
    created: float = field(default_factory=time.time)
    finished: float | None = None
    _cancel: threading.Event = field(default_factory=threading.Event, repr=False)

    def update(self, progress: float | None = None, message: str | None = None) -> None:
        if self._cancel.is_set():
            raise Cancelled()
        if progress is not None:
            self.progress = max(0.0, min(1.0, float(progress)))
        if message is not None:
            self.message = message

    @property
    def cancelled(self) -> bool:
        return self._cancel.is_set()

    def to_dict(self, include_result: bool = True) -> dict:
        data = {
            "id": self.id,
            "kind": self.kind,
            "state": self.state,
            "progress": round(self.progress, 4),
            "message": self.message,
            "error": self.error,
        }
        if include_result and self.state == "done":
            data["result"] = self.result
        return data


class JobRegistry:
    def __init__(self) -> None:
        self._jobs: dict[str, Job] = {}
        self._lock = threading.Lock()

    def start(self, kind: str, fn: Callable[[Job], Any]) -> Job:
        job = Job(kind=kind)
        with self._lock:
            self._prune()
            self._jobs[job.id] = job

        def run() -> None:
            job.state = "running"
            try:
                job.result = fn(job)
                job.state = "cancelled" if job.cancelled else "done"
                job.progress = 1.0 if job.state == "done" else job.progress
            except Cancelled:
                job.state = "cancelled"
                job.message = "Stopped."
            except Exception as exc:  # report every failure to the panel
                log.error("job %s (%s) failed:\n%s", job.id, kind, traceback.format_exc())
                job.state = "error"
                job.error = f"{type(exc).__name__}: {exc}"
            finally:
                job.finished = time.time()

        threading.Thread(target=run, name=f"job-{kind}-{job.id}", daemon=True).start()
        return job

    def get(self, job_id: str) -> Job | None:
        return self._jobs.get(job_id)

    def cancel(self, job_id: str) -> bool:
        job = self._jobs.get(job_id)
        if not job:
            return False
        job._cancel.set()
        return True

    def active(self, kind: str | None = None) -> list[Job]:
        return [j for j in self._jobs.values() if j.state in ("queued", "running") and (kind is None or j.kind == kind)]

    def _prune(self) -> None:
        cutoff = time.time() - 3600
        for key in [k for k, j in self._jobs.items() if j.finished and j.finished < cutoff]:
            del self._jobs[key]
