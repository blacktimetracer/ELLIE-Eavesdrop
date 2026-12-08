"""Model catalog and downloads (Hugging Face).

Every model lives in its own folder under %APPDATA%\\Eavesdrop\\models\\<id>.
A `.eavesdrop-complete` marker is written once a download finishes, so a
half-finished download never shows up as installed.
"""

from __future__ import annotations

import json
import logging
import shutil
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

from .config import data_dir, models_dir
from .jobs import Job

log = logging.getLogger("eavesdrop.models")

MARKER = ".eavesdrop-complete"


@dataclass
class ModelSpec:
    id: str
    name: str
    family: str  # parakeet | whisper
    vendor: str
    repo: str
    languages: list[str]
    sizeMB: int
    description: str
    badge: str = ""
    allow: list[str] | None = None
    ignore: list[str] | None = None
    onnx_name: str | None = None  # onnx-asr model type for parakeet
    custom: bool = False
    extra: dict = field(default_factory=dict)


CATALOG: list[ModelSpec] = [
    ModelSpec(
        id="parakeet-tdt-0.6b-v2",
        name="Parakeet TDT 0.6B v2",
        family="parakeet",
        vendor="NVIDIA",
        repo="istupakov/parakeet-tdt-0.6b-v2-onnx",
        onnx_name="nemo-parakeet-tdt-0.6b-v2",
        languages=["en"],
        sizeMB=2470,
        badge="Best for American English",
        description="NVIDIA's English model. Very accurate, punctuated, and extremely fast on an RTX card.",
        ignore=["*int8*", "*.md", ".gitattributes"],
    ),
    ModelSpec(
        id="parakeet-tdt-0.6b-v3",
        name="Parakeet TDT 0.6B v3",
        family="parakeet",
        vendor="NVIDIA",
        repo="istupakov/parakeet-tdt-0.6b-v3-onnx",
        onnx_name="nemo-parakeet-tdt-0.6b-v3",
        languages=["en", "fr", "de", "es", "it", "pt", "nl", "+18"],
        sizeMB=2560,
        badge="25 European languages",
        description="Multilingual Parakeet. Same speed as v2 and detects the language itself. No Arabic.",
        ignore=["*int8*", "*.md", ".gitattributes"],
    ),
    ModelSpec(
        id="whisper-large-v3",
        name="Whisper Large v3",
        family="whisper",
        vendor="OpenAI",
        repo="Systran/faster-whisper-large-v3",
        languages=["ar", "en", "+97"],
        sizeMB=3090,
        badge="Best for Arabic",
        description="The most accurate open model for Arabic (MSA and dialects). Slower, but a 4080 handles it well.",
    ),
    ModelSpec(
        id="whisper-large-v3-turbo",
        name="Whisper Large v3 Turbo",
        family="whisper",
        vendor="OpenAI",
        repo="mobiuslabsgmbh/faster-whisper-large-v3-turbo",
        languages=["ar", "en", "+97"],
        sizeMB=1620,
        badge="Fast multilingual",
        description="Pruned Large v3. Several times faster with a small accuracy cost. Good Arabic drafts.",
    ),
    ModelSpec(
        id="distil-whisper-large-v3",
        name="Distil-Whisper Large v3",
        family="whisper",
        vendor="Hugging Face",
        repo="Systran/faster-distil-whisper-large-v3",
        languages=["en"],
        sizeMB=1510,
        badge="English, Whisper-style",
        description="English-only distilled Whisper. A fallback if Parakeet struggles with a voice.",
    ),
    ModelSpec(
        id="whisper-medium.en",
        name="Whisper Medium (English)",
        family="whisper",
        vendor="OpenAI",
        repo="Systran/faster-whisper-medium.en",
        languages=["en"],
        sizeMB=1530,
        description="Mid-size English Whisper. Lighter on VRAM.",
    ),
    ModelSpec(
        id="whisper-small",
        name="Whisper Small",
        family="whisper",
        vendor="OpenAI",
        repo="Systran/faster-whisper-small",
        languages=["ar", "en", "+97"],
        sizeMB=484,
        badge="Quick tests",
        description="Small and quick. Fine for rough drafts and for testing settings.",
    ),
]

_custom_file = data_dir() / "custom_models.json"
_downloads: dict[str, Job] = {}
_lock = threading.Lock()


def _load_custom() -> list[ModelSpec]:
    if not _custom_file.exists():
        return []
    try:
        return [ModelSpec(**d) for d in json.loads(_custom_file.read_text("utf-8"))]
    except Exception as exc:
        log.warning("could not read custom models: %s", exc)
        return []


def all_specs() -> list[ModelSpec]:
    return CATALOG + _load_custom()


def get_spec(model_id: str) -> ModelSpec:
    for spec in all_specs():
        if spec.id == model_id:
            return spec
    raise KeyError(f"Unknown model {model_id}")


def model_path(model_id: str) -> Path:
    return models_dir() / model_id


def is_installed(model_id: str) -> bool:
    return (model_path(model_id) / MARKER).exists()


def add_custom(repo: str, name: str | None = None, family: str = "whisper") -> ModelSpec:
    model_id = "custom-" + repo.replace("/", "--").lower()
    spec = ModelSpec(
        id=model_id,
        name=name or repo.split("/")[-1],
        family=family,
        vendor="Custom",
        repo=repo,
        languages=["?"],
        sizeMB=0,
        badge="Custom",
        description=f"{repo} (CTranslate2 Whisper model from Hugging Face)",
        custom=True,
    )
    customs = [s for s in _load_custom() if s.id != model_id] + [spec]
    _custom_file.write_text(json.dumps([asdict(s) for s in customs], indent=1), "utf-8")
    return spec


def listing() -> list[dict]:
    out = []
    for spec in all_specs():
        d = asdict(spec)
        for k in ("allow", "ignore", "onnx_name", "extra"):
            d.pop(k, None)
        d["installed"] = is_installed(spec.id)
        job = _downloads.get(spec.id)
        if job and job.state in ("queued", "running"):
            d.update(downloading=True, progress=job.progress, message=job.message, jobId=job.id)
        elif job and job.state == "error":
            d["error"] = job.error
        out.append(d)
    return out


def _folder_bytes(path: Path) -> int:
    total = 0
    if path.exists():
        for p in path.rglob("*"):
            try:
                if p.is_file():
                    total += p.stat().st_size
            except OSError:
                pass
    return total


def _expected_bytes(spec: ModelSpec) -> int:
    try:
        from fnmatch import fnmatch

        from huggingface_hub import HfApi  # type: ignore

        info = HfApi().model_info(spec.repo, files_metadata=True)
        total = 0
        for s in info.siblings or []:
            name = s.rfilename
            if spec.allow and not any(fnmatch(name, pat) for pat in spec.allow):
                continue
            if spec.ignore and any(fnmatch(name, pat) for pat in spec.ignore):
                continue
            total += int(s.size or 0)
        return total
    except Exception as exc:
        log.info("size lookup failed for %s: %s", spec.repo, exc)
        return spec.sizeMB * 1024 * 1024


def download(job: Job, model_id: str) -> dict:
    from huggingface_hub import snapshot_download  # type: ignore

    spec = get_spec(model_id)
    with _lock:
        _downloads[model_id] = job
    target = model_path(model_id)
    target.mkdir(parents=True, exist_ok=True)
    job.update(0.0, f"Preparing {spec.name}")
    expected = max(1, _expected_bytes(spec))

    done = threading.Event()
    result: dict = {}

    def worker() -> None:
        try:
            snapshot_download(
                repo_id=spec.repo,
                local_dir=str(target),
                allow_patterns=spec.allow,
                ignore_patterns=spec.ignore,
            )
            result["ok"] = True
        except Exception as exc:  # surfaced through the job
            result["error"] = exc
        finally:
            done.set()

    threading.Thread(target=worker, daemon=True).start()
    while not done.wait(0.5):
        have = _folder_bytes(target)
        mb = have / 1048576
        job.update(min(0.99, have / expected), f"Downloading {spec.name} · {mb:,.0f} / {expected / 1048576:,.0f} MB")
    if "error" in result:
        raise result["error"]
    (target / MARKER).write_text(time.strftime("%Y-%m-%d %H:%M:%S"), "utf-8")
    job.update(1.0, f"{spec.name} installed")
    return {"id": model_id, "path": str(target)}


def delete(model_id: str) -> None:
    from . import engines

    engines.unload(model_id)
    path = model_path(model_id)
    if path.exists():
        shutil.rmtree(path, ignore_errors=True)
