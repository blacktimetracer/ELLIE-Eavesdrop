"""Decide which audio tracks carry dialogue.

For every track we measure how much of its *active* (non-silent) audio Silero
hears as speech. Dialogue tracks score high; music beds, ambience and sound
effects score low even when they are loud. Music with vocals lands in between
and is flagged as "mixed" so the editor can decide.
"""

from __future__ import annotations

import numpy as np

from .audio import SR, frame_rms
from .vad import WINDOW, speech_probs

ACTIVE_DB = -48.0  # frames quieter than this count as silence


def analyze_track(audio: np.ndarray, bins: int = 160) -> dict:
    duration = len(audio) / SR
    if audio.size == 0 or float(np.max(np.abs(audio))) < 1e-5:
        return _result("silent", 0.0, 0.0, 0.0, duration, np.zeros(bins), np.zeros(bins))

    probs = speech_probs(audio)
    rms = frame_rms(audio, WINDOW)
    n = min(len(probs), len(rms))
    probs, rms = probs[:n], rms[:n]
    db = 20 * np.log10(np.maximum(rms, 1e-7))
    active = db > ACTIVE_DB
    hop = WINDOW / SR

    active_s = float(active.sum() * hop)
    speech = (probs >= 0.5) & active
    speech_s = float(speech.sum() * hop)
    ratio = speech_s / active_s if active_s > 0 else 0.0
    mean_prob = float(probs[active].mean()) if active.any() else 0.0

    if active_s < 0.5:
        label = "silent"
    elif speech_s >= 1.5 and ratio >= 0.35:
        label = "dialogue"
    elif ratio >= 0.12 and speech_s >= 1.0:
        label = "mixed"
    else:
        label = "music/fx"

    # Downsampled strips for the panel: loudness and speech activity.
    level = _strip(np.clip((db + 60) / 60, 0, 1), bins)
    talk = _strip(np.where(active, probs, 0), bins)
    return _result(label, ratio, speech_s, active_s, duration, level, talk, mean_prob)


def _strip(x: np.ndarray, bins: int) -> np.ndarray:
    if x.size == 0:
        return np.zeros(bins)
    edges = np.linspace(0, len(x), bins + 1).astype(int)
    return np.array([float(x[a:b].max()) if b > a else 0.0 for a, b in zip(edges[:-1], edges[1:])])


def _result(label, ratio, speech_s, active_s, duration, level, talk, mean_prob=0.0) -> dict:
    return {
        "label": label,
        "isDialogue": label == "dialogue",
        "score": round(float(ratio), 3),
        "meanSpeechProb": round(float(mean_prob), 3),
        "speechSeconds": round(float(speech_s), 2),
        "activeSeconds": round(float(active_s), 2),
        "duration": round(float(duration), 3),
        "level": [round(float(v), 3) for v in level],
        "speech": [round(float(v), 3) for v in talk],
    }
