"""Rebuild each Premiere audio track as 16 kHz mono audio, straight from the source media.

The panel sends the clips on every audio track (source path, where it sits on the
timeline, where it starts in the source, speed). We decode only the parts that are
used, with ffmpeg, and lay them on a silent buffer that spans the processed range.
That way we never have to render the sequence through Media Encoder.
"""

from __future__ import annotations

import logging
import shutil
import subprocess
from dataclasses import dataclass
from functools import lru_cache
from typing import Callable, Iterable

import numpy as np

log = logging.getLogger("eavesdrop.audio")

SR = 16_000


@lru_cache(maxsize=1)
def ffmpeg_exe() -> str:
    try:
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        found = shutil.which("ffmpeg")
        if not found:
            raise RuntimeError("ffmpeg was not found. Re-run the Eavesdrop installer.")
        return found


@dataclass
class ClipSpec:
    path: str
    seq_start: float
    seq_end: float
    src_in: float
    speed: float = 1.0
    gain_db: float = 0.0

    @classmethod
    def from_dict(cls, d: dict) -> "ClipSpec":
        return cls(
            path=d["path"],
            seq_start=float(d["start"]),
            seq_end=float(d["end"]),
            src_in=float(d.get("inPoint", 0.0)),
            speed=float(d.get("speed", 1.0) or 1.0),
            gain_db=float(d.get("gainDb", 0.0) or 0.0),
        )


def _atempo_chain(speed: float) -> list[str]:
    """ffmpeg's atempo only takes 0.5..2.0, so chain it for bigger changes."""
    filters: list[str] = []
    s = abs(speed)
    if abs(s - 1.0) < 1e-3:
        return filters
    while s > 2.0:
        filters.append("atempo=2.0")
        s /= 2.0
    while s < 0.5:
        filters.append("atempo=0.5")
        s /= 0.5
    filters.append(f"atempo={s:.6f}")
    return filters


def decode_segment(path: str, offset: float, duration: float, speed: float = 1.0) -> np.ndarray:
    """Decode [offset, offset+duration*speed) of a media file to 16 kHz mono float32."""
    src_dur = max(0.0, duration * abs(speed))
    filters = _atempo_chain(speed)
    if speed < 0:
        filters.insert(0, "areverse")
    cmd = [
        ffmpeg_exe(),
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{max(0.0, offset):.4f}",
        "-t",
        f"{src_dur:.4f}",
        "-i",
        path,
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(SR),
    ]
    if filters:
        cmd += ["-af", ",".join(filters)]
    cmd += ["-f", "f32le", "-"]
    proc = subprocess.run(
        cmd,
        capture_output=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", "replace").strip().splitlines()
        raise RuntimeError(f"ffmpeg could not read {path}: {err[-1] if err else 'unknown error'}")
    return np.frombuffer(proc.stdout, dtype=np.float32).copy()


def render_track(
    clips: Iterable[ClipSpec],
    range_start: float,
    range_end: float,
    on_clip: Callable[[int, int], None] | None = None,
) -> np.ndarray:
    """Lay a track's clips onto a silent buffer covering [range_start, range_end)."""
    clips = list(clips)
    range_start = max(0.0, range_start)
    if range_end - range_start > 12 * 3600:
        raise ValueError(f"Refusing to build {(range_end - range_start) / 3600:.0f} hours of audio; the range looks wrong.")
    total = max(0, int(round((range_end - range_start) * SR)))
    out = np.zeros(total, dtype=np.float32)
    for idx, clip in enumerate(clips):
        if on_clip:
            on_clip(idx, len(clips))
        vis_start = max(clip.seq_start, range_start)
        vis_end = min(clip.seq_end, range_end)
        if vis_end - vis_start <= 0.01:
            continue
        src_offset = clip.src_in + (vis_start - clip.seq_start) * abs(clip.speed)
        try:
            pcm = decode_segment(clip.path, src_offset, vis_end - vis_start, clip.speed)
        except Exception as exc:
            log.warning("skipping clip %s: %s", clip.path, exc)
            continue
        if clip.gain_db:
            pcm *= float(10 ** (clip.gain_db / 20.0))
        a = int(round((vis_start - range_start) * SR))
        n = min(len(pcm), int(round((vis_end - vis_start) * SR)), total - a)
        if n > 0:
            out[a : a + n] += pcm[:n]
    return out


def mix(tracks: list[np.ndarray], weights: list[float] | None = None) -> np.ndarray:
    """Sum tracks and normalise so the loudest peak sits around -1 dBFS."""
    if not tracks:
        return np.zeros(0, dtype=np.float32)
    n = max(len(t) for t in tracks)
    out = np.zeros(n, dtype=np.float32)
    for i, t in enumerate(tracks):
        w = 1.0 if weights is None else float(weights[i])
        out[: len(t)] += t * w
    return normalize(out)


def normalize(x: np.ndarray, peak: float = 0.89) -> np.ndarray:
    if x.size == 0:
        return x
    m = float(np.max(np.abs(x)))
    if m < 1e-6:
        return x
    return (x * (peak / m)).astype(np.float32)


def frame_rms(x: np.ndarray, frame: int = 512) -> np.ndarray:
    """RMS per frame (32 ms at 16 kHz by default)."""
    if x.size == 0:
        return np.zeros(0, dtype=np.float32)
    n = len(x) // frame
    if n == 0:
        return np.array([float(np.sqrt(np.mean(x**2)))], dtype=np.float32)
    trimmed = x[: n * frame].reshape(n, frame)
    return np.sqrt(np.mean(trimmed**2, axis=1)).astype(np.float32)


def write_wav(path: str, x: np.ndarray) -> None:
    import soundfile as sf  # type: ignore

    sf.write(path, x, SR, subtype="PCM_16")
