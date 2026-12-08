"""GPU discovery and CUDA runtime setup.

On Windows, faster-whisper (CTranslate2) and onnxruntime-gpu both need the
CUDA 12 cuBLAS and cuDNN 9 DLLs. We install them from the `nvidia-*-cu12`
pip wheels and register their `bin` folders here, before any model loads.
"""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
import sys
from functools import lru_cache
from pathlib import Path

log = logging.getLogger("eavesdrop.gpu")

_dll_handles: list = []


def setup_cuda_dlls() -> list[str]:
    """Add the nvidia pip packages' DLL folders to the search path. Safe to call twice."""
    added: list[str] = []
    try:
        import nvidia  # type: ignore
    except ImportError:
        return added
    roots = [Path(p) for p in getattr(nvidia, "__path__", [])]
    for root in roots:
        for sub in root.iterdir() if root.exists() else []:
            for name in ("bin", "lib"):
                folder = sub / name
                if folder.is_dir():
                    path = str(folder)
                    if path in added:
                        continue
                    added.append(path)
                    os.environ["PATH"] = path + os.pathsep + os.environ.get("PATH", "")
                    if sys.platform == "win32" and hasattr(os, "add_dll_directory"):
                        try:
                            _dll_handles.append(os.add_dll_directory(path))
                        except OSError:
                            pass
    try:
        import onnxruntime as ort  # type: ignore

        if hasattr(ort, "preload_dlls"):
            ort.preload_dlls()
    except Exception as exc:  # pragma: no cover - depends on the machine
        log.debug("onnxruntime.preload_dlls failed: %s", exc)
    return added


@lru_cache(maxsize=1)
def gpu_info() -> dict:
    """Best-effort description of the NVIDIA GPU, without importing torch."""
    info = {"cuda": False, "name": None, "memory_mb": None, "ort_cuda": False, "ct2_cuda": False}
    smi = shutil.which("nvidia-smi")
    if smi:
        try:
            out = subprocess.run(
                [smi, "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
                capture_output=True,
                text=True,
                timeout=5,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            ).stdout.strip()
            if out:
                name, mem = [x.strip() for x in out.splitlines()[0].split(",")[:2]]
                info.update(cuda=True, name=name, memory_mb=int(float(mem)))
        except Exception as exc:  # pragma: no cover
            log.debug("nvidia-smi failed: %s", exc)
    try:
        import onnxruntime as ort  # type: ignore

        info["ort_cuda"] = "CUDAExecutionProvider" in ort.get_available_providers()
    except Exception:
        pass
    try:
        import ctranslate2  # type: ignore

        info["ct2_cuda"] = ctranslate2.get_cuda_device_count() > 0
    except Exception:
        pass
    info["cuda"] = bool(info["cuda"] or info["ort_cuda"] or info["ct2_cuda"])
    return info


def resolve_device(choice: str) -> str:
    """Map the panel's Auto/GPU/CPU toggle to 'cuda' or 'cpu'."""
    choice = (choice or "auto").lower()
    if choice == "cpu":
        return "cpu"
    if choice in ("gpu", "cuda"):
        return "cuda"
    return "cuda" if gpu_info()["cuda"] else "cpu"


def ort_providers(device: str) -> list[str]:
    if device == "cuda":
        return ["CUDAExecutionProvider", "CPUExecutionProvider"]
    return ["CPUExecutionProvider"]
