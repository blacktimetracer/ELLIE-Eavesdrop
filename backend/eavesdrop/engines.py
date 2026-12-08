"""Speech-to-text engines: NVIDIA Parakeet (onnx-asr) and Whisper (faster-whisper).

Both return the same thing: a list of words with sequence-relative times
  {"t": "word", "s": start_s, "e": end_s, "p": confidence 0..1}
"""

from __future__ import annotations

import gc
import logging
import math
import threading
from typing import Callable

import numpy as np

from . import models
from .audio import SR
from .gpu import ort_providers, resolve_device, setup_cuda_dlls
from .vad import VadSettings, speech_segments

log = logging.getLogger("eavesdrop.engines")

ProgressFn = Callable[[float, str], None]

_engines: dict[tuple[str, str], "BaseEngine"] = {}
_lock = threading.Lock()


def _fmt(t: float) -> str:
    return f"{int(t // 60):02d}:{int(t % 60):02d}"


class BaseEngine:
    family = "base"

    def __init__(self, spec: models.ModelSpec, device: str):
        self.spec = spec
        self.device = device

    def transcribe(self, audio: np.ndarray, language: str, vad: VadSettings, hints: str, progress: ProgressFn) -> tuple[list[dict], str]:
        raise NotImplementedError


class WhisperEngine(BaseEngine):
    family = "whisper"

    def __init__(self, spec: models.ModelSpec, device: str):
        super().__init__(spec, device)
        from faster_whisper import WhisperModel  # type: ignore

        compute = "float16" if device == "cuda" else "int8"
        self.model = WhisperModel(str(models.model_path(spec.id)), device=device, compute_type=compute)

    def transcribe(self, audio, language, vad, hints, progress):
        dur = max(0.01, len(audio) / SR)
        kwargs: dict = dict(
            language=None if language in (None, "", "auto") else language,
            word_timestamps=True,
            beam_size=5,
            condition_on_previous_text=False,
            temperature=[0.0, 0.2, 0.4],
        )
        if vad.mode in ("auto", "silero"):
            kwargs["vad_filter"] = True
            kwargs["vad_parameters"] = dict(
                threshold=vad.threshold,
                min_speech_duration_ms=vad.min_speech_ms,
                min_silence_duration_ms=vad.min_silence_ms,
                speech_pad_ms=vad.pad_ms,
            )
        elif vad.mode == "energy":
            segs = speech_segments(audio, vad)
            if segs:
                kwargs["clip_timestamps"] = [round(x, 3) for s, e in segs for x in (s, e)]
        if hints:
            kwargs["hotwords"] = hints
            kwargs["initial_prompt"] = hints
        segments, info = self.model.transcribe(audio, **kwargs)
        words: list[dict] = []
        for seg in segments:
            progress(min(1.0, seg.end / dur), f"Transcribing {_fmt(seg.end)} / {_fmt(dur)}")
            for w in seg.words or []:
                text = w.word.strip()
                if text:
                    words.append({"t": text, "s": float(w.start), "e": float(w.end), "p": float(w.probability), "seg": seg.id})
        return words, info.language or (language or "")


class ParakeetEngine(BaseEngine):
    family = "parakeet"
    max_chunk_s = 20.0
    batch = 8

    def __init__(self, spec: models.ModelSpec, device: str):
        super().__init__(spec, device)
        import onnx_asr  # type: ignore

        path = str(models.model_path(spec.id))
        try:
            base = onnx_asr.load_model(spec.onnx_name, path=path, providers=ort_providers(device))
        except Exception as exc:
            if device != "cuda":
                raise
            log.warning("Parakeet on GPU failed (%s); falling back to CPU", exc)
            self.device = "cpu"
            base = onnx_asr.load_model(spec.onnx_name, path=path, providers=ort_providers("cpu"))
        self.model = base.with_timestamps()

    def transcribe(self, audio, language, vad, hints, progress):
        dur = max(0.01, len(audio) / SR)
        v = VadSettings(**{**vad.__dict__, "max_chunk_s": self.max_chunk_s})
        if v.mode == "off":
            v.mode = "energy"  # Parakeet needs chunks; fall back to a loudness gate
        segs = speech_segments(audio, v)
        ov = max(0.0, v.overlap_s)
        words: list[dict] = []
        for b in range(0, len(segs), self.batch):
            group = segs[b : b + self.batch]
            chunks, offsets = [], []
            for s, e in group:
                a = max(0, int((s - ov) * SR))
                z = min(len(audio), int(math.ceil((e + ov) * SR)))
                chunks.append(np.ascontiguousarray(audio[a:z], dtype=np.float32))
                offsets.append(a / SR)
            results = self.model.recognize(chunks, sample_rate=SR)
            for (s, e), off, res in zip(group, offsets, results):
                for w in tokens_to_words(res, off, e + ov):
                    if s - 0.12 <= w["s"] < e + 0.02:
                        words.append(w)
            done_t = group[-1][1]
            progress(min(1.0, done_t / dur), f"Transcribing {_fmt(done_t)} / {_fmt(dur)}")
        words.sort(key=lambda w: w["s"])
        # de-duplicate words repeated in overlapping chunks
        out: list[dict] = []
        for w in words:
            if out and w["t"] == out[-1]["t"] and abs(w["s"] - out[-1]["s"]) < 0.15:
                continue
            out.append(w)
        return out, (language if language and language != "auto" else ("en" if self.spec.languages == ["en"] else "auto"))


def tokens_to_words(res, offset: float, hard_end: float) -> list[dict]:
    """Join SentencePiece tokens (a leading space starts a word) into timed words."""
    tokens = res.tokens or []
    stamps = res.timestamps or []
    logps = res.logprobs or [0.0] * len(tokens)
    raw: list[dict] = []
    for tok, ts, lp in zip(tokens, stamps, logps):
        if tok.startswith(" ") or not raw:
            text = tok.strip()
            if not text and raw:
                continue
            raw.append({"t": text, "s": offset + float(ts), "last": offset + float(ts), "lp": [lp]})
        else:
            raw[-1]["t"] += tok
            raw[-1]["last"] = offset + float(ts)
            raw[-1]["lp"].append(lp)
    words = []
    for i, w in enumerate(raw):
        if not w["t"]:
            continue
        nxt = raw[i + 1]["s"] if i + 1 < len(raw) else hard_end
        end = min(nxt, w["last"] + 0.32)
        end = max(end, w["s"] + 0.08)
        conf = float(math.exp(sum(w["lp"]) / max(1, len(w["lp"])))) if w["lp"] else 1.0
        words.append({"t": w["t"], "s": round(w["s"], 3), "e": round(end, 3), "p": round(min(1.0, conf), 3)})
    return words


def get_engine(model_id: str, device_choice: str, progress: ProgressFn | None = None) -> BaseEngine:
    spec = models.get_spec(model_id)
    if not models.is_installed(model_id):
        raise RuntimeError(f"{spec.name} is not downloaded yet. Download it in the Models tab.")
    device = resolve_device(device_choice)
    key = (model_id, device)
    with _lock:
        if key in _engines:
            return _engines[key]
        # keep one model in VRAM at a time
        for k in list(_engines):
            del _engines[k]
        gc.collect()
        if progress:
            progress(0.0, f"Loading {spec.name} on {'GPU' if device == 'cuda' else 'CPU'}")
        if device == "cuda":
            setup_cuda_dlls()
        cls = ParakeetEngine if spec.family == "parakeet" else WhisperEngine
        try:
            engine = cls(spec, device)
        except Exception as exc:
            if device == "cuda" and device_choice != "gpu":
                log.warning("GPU load failed (%s); using CPU", exc)
                engine = cls(spec, "cpu")
            else:
                raise
        _engines[key] = engine
        return engine


def unload(model_id: str | None = None) -> None:
    with _lock:
        for k in list(_engines):
            if model_id is None or k[0] == model_id:
                del _engines[k]
    gc.collect()


def loaded() -> str | None:
    return next(iter(_engines), (None,))[0] if _engines else None
