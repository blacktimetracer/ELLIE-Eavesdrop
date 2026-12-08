"""Paths and defaults shared by the backend."""

from __future__ import annotations

import os
import sys
from pathlib import Path

DEFAULT_PORT = 31774  # ELLIE is unit 31773; Eavesdrop listens one door down.


def data_dir() -> Path:
    """Folder that holds models, caches and logs (shared with the panel)."""
    override = os.environ.get("EAVESDROP_HOME")
    if override:
        base = Path(override)
    elif sys.platform == "win32":
        base = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming")) / "Eavesdrop"
    else:
        base = Path.home() / ".eavesdrop"
    base.mkdir(parents=True, exist_ok=True)
    return base


def models_dir() -> Path:
    path = Path(os.environ.get("EAVESDROP_MODELS", data_dir() / "models"))
    path.mkdir(parents=True, exist_ok=True)
    return path


def cache_dir() -> Path:
    path = data_dir() / "cache"
    path.mkdir(parents=True, exist_ok=True)
    return path


def log_path() -> Path:
    return data_dir() / "backend.log"
