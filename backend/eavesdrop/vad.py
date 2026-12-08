"""Voice activity detection (Silero, via faster-whisper's bundled ONNX model).

The panel's Advanced Settings map onto these options:

  Silence Sensitivity   -> threshold                (0.30 .. 0.90)
  Ignore Tiny Blips     -> min_speech_duration_ms    (100 .. 600)
  Minimum Pause to Split-> min_silence_duration_ms   (100 .. 800)
  Edge Cushion          -> speech_pad_ms             (0 .. 150)
  Segment Overlap       -> extra audio around each chunk sent to the model (0 .. 0.30 s)
  Max Line Length (time)-> handled by the caption builder in the panel
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .audio import SR, frame_rms

WINDOW = 512  # Silero window at 16 kHz = 32 ms


@dataclass
class VadSettings:
    mode: str = "auto"  # auto | silero | energy | off
    threshold: float = 0.5
    min_speech_ms: int = 250
    min_silence_ms: int = 100
    pad_ms: int = 30
    overlap_s: float = 0.10
    max_chunk_s: float = 20.0

    @classmethod
    def from_dict(cls, d: dict | None) -> "VadSettings":
        d = d or {}
        return cls(
            mode=str(d.get("mode", "auto")).lower(),
            threshold=float(d.get("threshold", 0.5)),
            min_speech_ms=int(d.get("minSpeechMs", 250)),
            min_silence_ms=int(d.get("minSilenceMs", 100)),
            pad_ms=int(d.get("padMs", 30)),
            overlap_s=float(d.get("overlapS", 0.10)),
            max_chunk_s=float(d.get("maxChunkS", 20.0)),
        )


def speech_probs(audio: np.ndarray) -> np.ndarray:
    """Speech probability for every 32 ms window."""
    if audio.size == 0:
        return np.zeros(0, dtype=np.float32)
    try:
        from faster_whisper.vad import get_vad_model  # type: ignore

        model = get_vad_model()
        padded = np.pad(audio, (0, WINDOW - audio.shape[0] % WINDOW))
        return np.asarray(model(padded), dtype=np.float32).reshape(-1)
    except Exception:
        # No Silero available: fall back to a loudness gate so the panel still works.
        rms = frame_rms(audio, WINDOW)
        db = 20 * np.log10(np.maximum(rms, 1e-6))
        return np.clip((db + 50) / 20, 0, 1).astype(np.float32)


def speech_segments(audio: np.ndarray, vad: VadSettings) -> list[tuple[float, float]]:
    """Speech regions in seconds, relative to the start of `audio`."""
    dur = len(audio) / SR
    if audio.size == 0:
        return []
    if vad.mode == "off":
        return _split_long([(0.0, dur)], vad.max_chunk_s)
    if vad.mode in ("auto", "silero"):
        try:
            from faster_whisper.vad import VadOptions, get_speech_timestamps  # type: ignore

            opts = VadOptions(
                threshold=vad.threshold,
                min_speech_duration_ms=vad.min_speech_ms,
                min_silence_duration_ms=vad.min_silence_ms,
                speech_pad_ms=vad.pad_ms,
                max_speech_duration_s=vad.max_chunk_s,
            )
            stamps = get_speech_timestamps(audio, opts, sampling_rate=SR)
            return [(s["start"] / SR, s["end"] / SR) for s in stamps]
        except ImportError:
            if vad.mode == "silero":
                raise
    return _energy_segments(audio, vad)


def _energy_segments(audio: np.ndarray, vad: VadSettings) -> list[tuple[float, float]]:
    rms = frame_rms(audio, WINDOW)
    db = 20 * np.log10(np.maximum(rms, 1e-6))
    floor = np.percentile(db, 20)
    gate = floor + 6 + (vad.threshold - 0.3) * 20
    active = db > gate
    hop = WINDOW / SR
    segs: list[list[float]] = []
    for i, on in enumerate(active):
        t = i * hop
        if on:
            if segs and t - segs[-1][1] <= vad.min_silence_ms / 1000:
                segs[-1][1] = t + hop
            else:
                segs.append([t, t + hop])
    pad = vad.pad_ms / 1000
    dur = len(audio) / SR
    out = [
        (max(0.0, s - pad), min(dur, e + pad))
        for s, e in segs
        if (e - s) * 1000 >= vad.min_speech_ms
    ]
    return _split_long(out, vad.max_chunk_s)


def _split_long(segs: list[tuple[float, float]], max_len: float) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    for s, e in segs:
        while e - s > max_len:
            out.append((s, s + max_len))
            s += max_len
        out.append((s, e))
    return out
