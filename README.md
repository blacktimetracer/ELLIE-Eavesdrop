# EAVESDROP

**An ELLIE experimental project.** A Premiere Pro panel that listens to your timeline, finds the dialogue, transcribes it locally on your GPU, and turns it into caption MOGRTs you can keep editing.

```
 ┌ LISTEN ─────────┐   ┌ TRANSCRIPT ─────────────┐   ┌ CAPTIONS ──────────┐
 │ detect dialogue │ → │ edit · find · replace   │ → │ MOGRT layer        │
 │ per audio track │   │ fix rules (play → Plae) │   │ Apply / Start Over │
 └─────────────────┘   └─────────────────────────┘   └────────────────────┘
        local engine (Parakeet / Whisper) on 127.0.0.1:31774
```

## What it does

| Tab | What you get |
| --- | --- |
| **Listen** | Reads every audio track's clips straight from the source media, scores how much of each track is speech (Silero VAD) and ticks the dialogue tracks for you. Music beds and SFX are left out. Pick the model, language (Auto, American English, Arabic, …) and names/brands to listen for, then **Transcribe**. Also loads captions from an `.srt`/`.vtt` file, or reads the text of an existing MOGRT caption layer. |
| **Transcript** | Every caption as an editable line (or as paragraphs). Find with match case / whole word / regex, Replace, **Replace All**, and **Fix rules** that run after every transcription (e.g. `i → I`, `play → Plae`). Unsure words are underlined. Click a timecode to jump the playhead. |
| **Apply** | Rewrites the text of the caption MOGRTs that are already on the timeline, **in place**. It never moves, re-times or recreates a clip; captions you deleted in Premiere stay deleted. |
| **Start Over** | Deletes the caption MOGRTs in the range, re-cuts captions from the current transcript and lays down a fresh MOGRT layer. |
| **Captions** | Insert as (style + 16x9 / 1x1 / 9x16 variant, picked from the sequence's frame size), single or double lines and which MOGRT text field each goes in, characters per caption per orientation, single-word captions, pause split, max caption length, remove gaps / punctuation / line breaks, case, optional Premiere caption track, Create on a new or existing track, Update a track, Full sequence or In to Out. |
| **Library** | Import your own `.mogrt` files. Each style holds a 16x9, 1x1 and 9x16 version (files named like `9-16 My Style.mogrt` are sorted automatically). Click an empty slot to add that version, right-click a slot to remove it. For bulk adds, copy MOGRTs into the MOGRT folder (`Documents\Eavesdrop MOGRTs` by default, changeable in the Library): new and changed files are imported automatically when the panel opens or the folder changes, or with Rescan. With Include subfolders on (the default), every nested folder is searched. The size comes from the file name (`16x9`, `16-9`, `16•9`, `16 9`...) or from a folder called Landscape / Portrait / Square, and the style name is the file name without the size (`Portrait\9•16 Akira Subtitles.mogrt` → Akira Subtitles); a file named only by size (`Bold Pop\9x16.mogrt`) takes its folder's name. Folder MOGRTs are used in place, not copied. |
| **Style** | Style one caption in Premiere's Properties panel, select it, **Read selected**, then **Sync All** (every MOGRT on that track gets the same properties, text untouched), **Make Default** (future captions of this style + aspect), or **Save Preset** under a client name. Presets can be pushed to the selection, synced to a track, or used for new captions. |
| **Models** | Download / delete models, Auto / GPU / CPU toggle, add any CTranslate2 Whisper model from Hugging Face. |

### Models

| Model | Languages | Use it for |
| --- | --- | --- |
| NVIDIA Parakeet TDT 0.6B v2 | English | American English. Fastest and most accurate English here. |
| NVIDIA Parakeet TDT 0.6B v3 | 25 European languages | Multilingual European content. No Arabic. |
| Whisper Large v3 | 99 incl. Arabic | **Arabic** (MSA and dialects), best accuracy. |
| Whisper Large v3 Turbo | 99 incl. Arabic | Faster Arabic / multilingual drafts. |
| Distil-Whisper Large v3, Whisper Medium.en, Whisper Small | English / multi | Fallbacks and quick tests. |

Parakeet runs through [onnx-asr](https://github.com/istupakov/onnx-asr) on ONNX Runtime CUDA; Whisper runs through [faster-whisper](https://github.com/SYSTRAN/faster-whisper) (CTranslate2, float16 on the GPU). Models download to `%APPDATA%\Eavesdrop\models`.

## Install (Windows, Premiere Pro 2022 or newer)

1. Double-click **`install\Install Eavesdrop.bat`**. It
   - allows unsigned CEP panels (`PlayerDebugMode` for CSXS 9 to 12),
   - links `extension\` into `%APPDATA%\Adobe\CEP\extensions\com.ellie.eavesdrop`,
   - finds Python 3.10 to 3.13 (installs 3.12 with winget if missing), builds `backend\.venv` and installs the engine with CUDA support (cuBLAS + cuDNN come as pip wheels, no CUDA toolkit needed).
2. Restart Premiere Pro → **Window → Extensions → Eavesdrop**.
3. Open **Models**, download *Parakeet TDT 0.6B v2* (English) and *Whisper Large v3* (Arabic).
4. **Library → Import MOGRT** and add your caption templates.

The panel starts the engine by itself. To watch its log, run `install\Start Engine (debug).bat`; the log file is `%APPDATA%\Eavesdrop\backend.log`.

`install.ps1 -CpuOnly` installs without CUDA. `install\uninstall.ps1` removes the panel link.

## Typical session

1. **Listen → Detect dialogue → Transcribe.**
2. **Transcript**: fix names. `play` → `Plae`, Replace All. Save it as a rule so it happens automatically next time.
3. **Captions → Add MOGRTs** (new track), or **Start Over** from the Transcript dock.
4. Restyle one caption in Premiere → **Style → Read selected → Sync All**, then **Make Default** or **Save Preset** for the client.
5. Keep editing the transcript and press **Apply**. Text updates in place; your manual moves and deletions are respected.

## Layout

```
extension/            CEP panel (HTML/CSS/JS) + jsx/eavesdrop.jsx (ExtendScript host)
  js/transcript.js    transcript model: words → captions, timing-safe edits, find/replace, SRT
  js/app.js           panel controller
  js/mock.js          demo mode when opened in a normal browser
backend/eavesdrop/    local engine (python -m eavesdrop.server)
  audio.py            rebuilds each audio track from source media with ffmpeg
  dialogue.py, vad.py dialogue detection and VAD (Silero)
  engines.py          Parakeet (onnx-asr) and Whisper (faster-whisper)
  models.py           catalog + Hugging Face downloads
  mogrt.py            reads .mogrt name, text fields and thumbnail
install/              Windows installer
tests/                node + python tests
```

Open `extension/index.html` in any browser to click through the panel with sample data.

## Notes and limits

- **Why CEP and not UXP:** Premiere's UXP API cannot yet enumerate or edit MOGRT parameters; ExtendScript can, and Adobe has said CEP/ExtendScript stays supported until UXP reaches parity. The panel is plain HTML/JS, so moving it to UXP later is a port of `host.js` + `eavesdrop.jsx`.
- Dialogue detection decodes clips from their source files. Nested sequences and merged clips are skipped (the panel lists them); clip gain and audio effects are not applied.
- "Captions Track" in *Process captions from* reads an existing MOGRT caption layer. Premiere's own caption tracks cannot be read by scripts; export them as `.srt` and use *Captions File*.
- Text edits keep the MOGRT's font and style. Keyframed properties are skipped by Sync All.
- Apply matches captions to clips by Premiere's clip `nodeId`, so moved or trimmed captions still update.

## Tests

```
node tests/transcript.test.js
python -m unittest discover -s tests -p "test_*.py"   # from the repo root, with backend on PYTHONPATH
```

Fonts: Barlow, Barlow Condensed, Big Shoulders Display, JetBrains Mono (SIL Open Font License).
