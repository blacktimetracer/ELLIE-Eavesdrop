"""Eavesdrop engine: a small local HTTP server the Premiere panel talks to.

    python -m eavesdrop.server --port 31774

Only listens on 127.0.0.1. Long work (analysis, transcription, downloads) runs
as background jobs that the panel polls.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import socket
import sys
import threading
import time
import traceback
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from logging.handlers import RotatingFileHandler

from . import __version__
from .config import DEFAULT_PORT, log_path, models_dir

log = logging.getLogger("eavesdrop")

IDLE_EXIT_S = 15 * 60  # quit when no panel has talked to us for 15 minutes
_last_seen = time.time()
_analyses: dict[str, dict] = {}
_analyses_lock = threading.Lock()


def _setup_logging() -> None:
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s")
    fh = RotatingFileHandler(log_path(), maxBytes=2_000_000, backupCount=2, encoding="utf-8")
    fh.setFormatter(fmt)
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(fh)
    if sys.stderr:
        sh = logging.StreamHandler()
        sh.setFormatter(fmt)
        root.addHandler(sh)


# ------------------------------------------------------------------ handlers


def h_status(_body):
    from . import engines
    from .gpu import gpu_info

    return {
        "ok": True,
        "version": __version__,
        "host": socket.gethostname(),
        "gpu": gpu_info(),
        "modelsDir": str(models_dir()),
        "loaded": engines.loaded(),
        "pid": os.getpid(),
    }


def h_models(_body):
    from . import models

    return {"models": models.listing()}


def h_models_download(body):
    from . import models

    model_id = body["id"]
    models.get_spec(model_id)  # unknown ids fail fast (KeyError -> 500 with message)
    running = models._downloads.get(model_id)
    if running and running.state in ("queued", "running"):
        return running.to_dict()
    job = JOBS.start("download", lambda j: models.download(j, model_id))
    return job.to_dict()


def h_models_delete(body):
    from . import models

    models.delete(body["id"])
    return {"ok": True}


def h_models_custom(body):
    from . import models

    repo = str(body.get("repo", "")).strip()
    if "/" not in repo:
        raise ValueError("Use the Hugging Face form owner/name")
    spec = models.add_custom(repo, body.get("name") or None)
    return {"ok": True, "id": spec.id}


MAX_RANGE_S = 6 * 3600  # one float32 buffer per track: 6 h is ~1.4 GB per track at 16 kHz


def _clamp_range(start: float, end: float, tracks: list[dict]) -> tuple[float, float]:
    """Keep the processed range on the timeline and inside the audio that is actually there.

    Premiere reports an unset in/out point as a sentinel far outside the sequence
    (an in point around -400000 s), which once asked for a 24 GB buffer.
    """
    start = max(0.0, float(start))
    end = float(end)
    ends = [float(c["end"]) for t in tracks for c in t.get("clips", []) if c.get("end") is not None]
    if ends:
        end = min(end, max(ends))
    if not end > start:
        raise ValueError("The processed range is empty. Check the sequence in/out points.")
    if end - start > MAX_RANGE_S:
        raise ValueError(
            f"The processed range is {(end - start) / 3600:.1f} hours long. Set in/out points "
            f"around the part to transcribe (up to {MAX_RANGE_S // 3600} hours at a time)."
        )
    return start, end


def _render_tracks(job, tracks: list[dict], start: float, end: float, p0: float, p1: float) -> dict:
    from .audio import ClipSpec, render_track

    out = {}
    n = max(1, len(tracks))
    for i, t in enumerate(tracks):
        clips = [ClipSpec.from_dict(c) for c in t.get("clips", [])]
        label = t.get("name") or f"A{t['index'] + 1}"

        def on_clip(ci, cn, i=i, label=label):
            frac = (i + (ci / max(1, cn))) / n
            job.update(p0 + (p1 - p0) * frac, f"Decoding {label} · clip {ci + 1} of {cn}")

        out[int(t["index"])] = render_track(clips, start, end, on_clip)
    return out


def h_analyze(body):
    tracks = body.get("tracks", [])
    start, end = _clamp_range(body["rangeStart"], body["rangeEnd"], tracks)

    def run(job):
        from .dialogue import analyze_track

        audio = _render_tracks(job, tracks, start, end, 0.0, 0.7)
        results = []
        for k, (idx, x) in enumerate(audio.items()):
            job.update(0.7 + 0.3 * k / max(1, len(audio)), f"Listening for voices on A{idx + 1}")
            r = analyze_track(x)
            r["index"] = idx
            results.append(r)
        analysis_id = uuid.uuid4().hex[:10]
        with _analyses_lock:
            _analyses[analysis_id] = {"start": start, "end": end, "audio": audio, "at": time.time()}
            for key in sorted(_analyses, key=lambda k: _analyses[k]["at"])[:-2]:
                del _analyses[key]
        return {"analysisId": analysis_id, "rangeStart": start, "rangeEnd": end, "tracks": results}

    return JOBS.start("analyze", run).to_dict()


def h_transcribe(body):
    start, end = _clamp_range(body["rangeStart"], body["rangeEnd"], body.get("tracks", []))
    wanted = [int(i) for i in body.get("trackIndexes", [])]

    def run(job):
        from . import engines
        from .audio import mix, write_wav
        from .config import cache_dir
        from .vad import VadSettings

        cached = _analyses.get(body.get("analysisId") or "")
        audio = {}
        if cached and abs(cached["start"] - start) < 1e-3 and abs(cached["end"] - end) < 1e-3:
            audio = {i: cached["audio"][i] for i in wanted if i in cached["audio"]}
        missing = [t for t in body.get("tracks", []) if int(t["index"]) in wanted and int(t["index"]) not in audio]
        if missing:
            audio.update(_render_tracks(job, missing, start, end, 0.0, 0.2))
        if not audio:
            raise RuntimeError("No audio on the chosen tracks inside the processed range.")
        job.update(0.2, "Mixing dialogue tracks")
        mixed = mix([audio[i] for i in sorted(audio)])
        try:
            write_wav(str(cache_dir() / "last_mix.wav"), mixed)
        except Exception:
            pass

        def prog(p, msg):
            job.update(0.3 + 0.68 * p, msg)

        engine = engines.get_engine(body["model"], body.get("device", "auto"), prog)
        prog(0.0, "Transcribing")
        vad = VadSettings.from_dict(body.get("vad"))
        words, language = engine.transcribe(mixed, body.get("language", "auto"), vad, (body.get("hints") or "").strip(), prog)
        for w in words:
            w["s"] = round(w["s"] + start, 3)
            w["e"] = round(w["e"] + start, 3)
        job.update(1.0, f"{len(words)} words")
        return {
            "words": words,
            "language": language,
            "model": body["model"],
            "device": engine.device,
            "duration": end - start,
            "rangeStart": start,
        }

    return JOBS.start("transcribe", run).to_dict()


def h_mogrt_inspect(body):
    from .mogrt import inspect

    return inspect(body["path"])


ROUTES = {
    ("GET", "/status"): h_status,
    ("GET", "/models"): h_models,
    ("POST", "/models/download"): h_models_download,
    ("POST", "/models/delete"): h_models_delete,
    ("POST", "/models/custom"): h_models_custom,
    ("POST", "/analyze"): h_analyze,
    ("POST", "/transcribe"): h_transcribe,
    ("POST", "/mogrt/inspect"): h_mogrt_inspect,
}


class Handler(BaseHTTPRequestHandler):
    server_version = f"Eavesdrop/{__version__}"

    def log_message(self, fmt, *args):  # quiet: the panel polls a lot
        pass

    def _send(self, code: int, payload) -> None:
        data = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self._send(204, {})

    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def _dispatch(self, method: str) -> None:
        global _last_seen
        _last_seen = time.time()
        path = self.path.split("?", 1)[0]
        try:
            body = {}
            if method == "POST":
                n = int(self.headers.get("Content-Length") or 0)
                if n:
                    body = json.loads(self.rfile.read(n).decode("utf-8") or "{}")
            if path.startswith("/jobs/"):
                parts = path.strip("/").split("/")
                job = JOBS.get(parts[1])
                if not job:
                    return self._send(404, {"error": "No such job"})
                if len(parts) > 2 and parts[2] == "cancel":
                    JOBS.cancel(job.id)
                    return self._send(200, {"ok": True})
                return self._send(200, job.to_dict())
            if path == "/shutdown" and method == "POST":
                self._send(200, {"ok": True})
                threading.Thread(target=lambda: (time.sleep(0.3), os._exit(0)), daemon=True).start()
                return
            fn = ROUTES.get((method, path))
            if not fn:
                return self._send(404, {"error": f"No route {method} {path}"})
            self._send(200, fn(body))
        except Exception as exc:
            log.error("%s %s failed:\n%s", method, path, traceback.format_exc())
            self._send(500, {"error": f"{type(exc).__name__}: {exc}"})


from .jobs import JobRegistry  # noqa: E402

JOBS = JobRegistry()


def _idle_watch() -> None:
    while True:
        time.sleep(30)
        busy = JOBS.active()
        if not busy and time.time() - _last_seen > IDLE_EXIT_S:
            log.info("No panel for %d minutes, shutting down.", IDLE_EXIT_S // 60)
            os._exit(0)


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description="Eavesdrop local engine")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT)
    ap.add_argument("--parent-pid", type=int, default=0, help="accepted for compatibility; unused")
    ap.add_argument("--no-idle-exit", action="store_true")
    args = ap.parse_args(argv)
    _setup_logging()
    try:
        from .gpu import setup_cuda_dlls

        setup_cuda_dlls()
    except Exception as exc:
        log.warning("CUDA setup: %s", exc)
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    srv.daemon_threads = True
    log.info("Eavesdrop engine %s listening on 127.0.0.1:%d (models in %s)", __version__, args.port, models_dir())
    if not args.no_idle_exit:
        threading.Thread(target=_idle_watch, daemon=True).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
