"""Backend tests that need no models: python -m unittest discover -s tests -p "test_*.py" (backend on PYTHONPATH)."""
import base64
import json
import os
import sys
import tempfile
import unittest
import zipfile
from types import SimpleNamespace

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
os.environ.setdefault("EAVESDROP_HOME", tempfile.mkdtemp())

import numpy as np  # noqa: E402

from eavesdrop import audio, dialogue, mogrt  # noqa: E402
from eavesdrop.engines import tokens_to_words  # noqa: E402
from eavesdrop.vad import VadSettings, speech_segments  # noqa: E402

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")


class Tokens(unittest.TestCase):
    def test_words_from_tokens(self):
        r = SimpleNamespace(tokens=[" so", " I", "'", "ve", " Pl", "ae", "."], timestamps=[0, 0.3, 0.38, 0.46, 0.8, 0.88, 1.0], logprobs=[-0.05] * 7)
        w = tokens_to_words(r, 5.0, 7.0)
        self.assertEqual([x["t"] for x in w], ["so", "I've", "Plae."])
        self.assertAlmostEqual(w[0]["s"], 5.0)
        self.assertTrue(all(x["e"] > x["s"] for x in w))
        self.assertTrue(all(w[i]["e"] <= w[i + 1]["s"] + 1e-9 for i in range(len(w) - 1)))


class Mogrt(unittest.TestCase):
    def test_inspect(self):
        d = tempfile.mkdtemp()
        p = os.path.join(d, "9-16 Comic Subtitles.mogrt")
        with zipfile.ZipFile(p, "w") as z:
            z.writestr("definition.json", json.dumps({"clientControls": [
                {"label": {"strDB": [{"localeString": "en_US", "str": "Text"}]}, "type": 6},
                {"label": {"strDB": [{"localeString": "en_US", "str": "Stroke Color"}]}, "type": 2}]}))
            z.writestr("thumb.png", PNG)
        info = mogrt.inspect(p)
        self.assertEqual(info["aspect"], "9x16")
        self.assertEqual(info["params"][0], {"name": "Text", "type": "text"})
        self.assertTrue(info["thumbnail"].startswith("data:image/png"))


class Audio(unittest.TestCase):
    def test_atempo_chain(self):
        self.assertEqual(audio._atempo_chain(1.0), [])
        self.assertEqual(audio._atempo_chain(4.0), ["atempo=2.0", "atempo=2.000000"])

    def test_silence_is_silent(self):
        r = dialogue.analyze_track(np.zeros(16000 * 3, dtype=np.float32))
        self.assertEqual(r["label"], "silent")

    def test_tone_is_not_dialogue(self):
        t = np.arange(16000 * 4) / 16000
        r = dialogue.analyze_track((0.3 * np.sin(2 * np.pi * 440 * t)).astype(np.float32))
        self.assertFalse(r["isDialogue"])

    def test_energy_vad_finds_bursts(self):
        x = np.zeros(16000 * 4, dtype=np.float32)
        x[16000:24000] = 0.4 * np.random.RandomState(0).randn(8000)
        segs = speech_segments(x, VadSettings(mode="energy"))
        self.assertEqual(len(segs), 1)
        self.assertLess(abs(segs[0][0] - 1.0), 0.1)


if __name__ == "__main__":
    unittest.main()
