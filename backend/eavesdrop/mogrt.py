"""Peek inside a .mogrt (it is a zip) for its name, size, text fields and thumbnail."""

from __future__ import annotations

import base64
import json
import re
import zipfile
from pathlib import Path

IMAGE_EXT = (".png", ".jpg", ".jpeg", ".gif", ".webp")


def _label(obj) -> str:
    """MOGRT labels are often {"strDB":[{"localeString":"en_US","str":"Text"}]}."""
    if isinstance(obj, str):
        return obj
    if isinstance(obj, dict):
        if "strDB" in obj and obj["strDB"]:
            for entry in obj["strDB"]:
                if entry.get("localeString", "").startswith("en"):
                    return entry.get("str", "")
            return obj["strDB"][0].get("str", "")
        for key in ("str", "name", "label"):
            if key in obj and isinstance(obj[key], str):
                return obj[key]
    return ""


def _walk(obj):
    if isinstance(obj, dict):
        yield obj
        for v in obj.values():
            yield from _walk(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _walk(v)


def _params(defn: dict) -> list[dict]:
    out, seen = [], set()
    for node in _walk(defn):
        controls = node.get("clientControls") if isinstance(node, dict) else None
        if not isinstance(controls, list):
            continue
        for c in controls:
            name = _label(c.get("label")) or _label(c.get("uiName")) or c.get("id", "")
            if not name or name in seen:
                continue
            seen.add(name)
            blob = json.dumps(c).lower()
            ctype = c.get("type")
            if "textedit" in blob or "fontedit" in blob or ctype in (6, "text", "sourcetext"):
                kind = "text"
            elif "color" in name.lower() or ctype in (2, "color"):
                kind = "color"
            elif ctype in (3, "checkbox"):
                kind = "checkbox"
            elif ctype in (7, "dropdown"):
                kind = "dropdown"
            elif ctype in (9, 10, "group"):
                kind = "group"
            else:
                kind = "number"
            out.append({"name": name, "type": kind})
    return out


def _size(defn: dict) -> tuple[int | None, int | None]:
    for node in _walk(defn):
        for wk, hk in (("width", "height"), ("frameWidth", "frameHeight"), ("w", "h")):
            w, h = node.get(wk), node.get(hk)
            if isinstance(w, (int, float)) and isinstance(h, (int, float)) and w >= 200 and h >= 200:
                return int(w), int(h)
    return None, None


def aspect_of(w: int | None, h: int | None, name: str) -> str:
    if w and h:
        r = w / h
        return "16x9" if r > 1.2 else "9x16" if r < 0.83 else "1x1"
    if re.search(r"9\s*[-x:_ ]\s*16|vertical|portrait|reel|story", name, re.I):
        return "9x16"
    if re.search(r"(^|\D)1\s*[-x:_ ]\s*1(\D|$)|square", name, re.I):
        return "1x1"
    return "16x9"


def inspect(path: str) -> dict:
    p = Path(path)
    if not p.exists():
        raise FileNotFoundError(path)
    info = {"name": p.stem, "params": [], "thumbnail": None, "width": None, "height": None}
    with zipfile.ZipFile(p) as z:
        names = z.namelist()
        defn_name = next((n for n in names if n.lower().endswith("definition.json")), None)
        if defn_name:
            try:
                defn = json.loads(z.read(defn_name).decode("utf-8-sig"))
                info["params"] = _params(defn)
                info["width"], info["height"] = _size(defn)
                src = defn.get("sourceInfoLocalized") or {}
                for loc in src.values() if isinstance(src, dict) else []:
                    if isinstance(loc, dict) and loc.get("name"):
                        info["name"] = loc["name"]
                        break
            except Exception:
                pass
        thumbs = [n for n in names if n.lower().endswith(IMAGE_EXT)]
        thumbs.sort(key=lambda n: (0 if "thumb" in n.lower() else 1, z.getinfo(n).file_size))
        for n in thumbs:
            data = z.read(n)
            if len(data) > 600_000:
                continue
            ext = n.rsplit(".", 1)[-1].lower().replace("jpg", "jpeg")
            info["thumbnail"] = f"data:image/{ext};base64," + base64.b64encode(data).decode("ascii")
            break
    if not any(x["type"] == "text" for x in info["params"]):
        info["params"].insert(0, {"name": "Text", "type": "text"})
    info["aspect"] = aspect_of(info["width"], info["height"], p.stem)
    return info
