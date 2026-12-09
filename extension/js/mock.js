/*
 * Demo mode. When the panel is opened in a normal browser (not inside Premiere)
 * this fakes a sequence, the engine and Premiere's scripting so every screen can
 * be clicked through. Nothing here runs inside Premiere.
 */
(function () {
  'use strict';
  if (window.CEP && CEP.available) return;

  var DEMO = (window.EVDemo = { active: true });
  var nodeSeq = 1000;

  var seq = {
    id: 'demo-seq-0001',
    name: 'PLAE_Launch_Interview_9x16',
    fps: 29.97,
    width: 1080,
    height: 1920,
    duration: 46.2,
    inPoint: 0,
    outPoint: 46.2,
    playhead: 0,
    videoTracks: [
      { index: 0, name: 'V1', clipCount: 6, mogrtCount: 0 },
      { index: 1, name: 'V2', clipCount: 4, mogrtCount: 0 },
      { index: 2, name: 'V3', clipCount: 0, mogrtCount: 0 }
    ],
    audioTracks: [
      { index: 0, name: 'A1', label: 'Lav · Host', muted: false, clips: [{ name: 'LAV_01.wav', path: 'D:/Footage/LAV_01.wav', start: 0, end: 46.2, inPoint: 12.4 }] },
      { index: 1, name: 'A2', label: 'Boom', muted: false, clips: [{ name: 'A001_C003.mov', path: 'D:/Footage/A001_C003.mov', start: 0, end: 46.2, inPoint: 30.1 }] },
      { index: 2, name: 'A3', label: 'Music bed', muted: false, clips: [{ name: 'bed_lofi.mp3', path: 'D:/Music/bed_lofi.mp3', start: 0, end: 46.2, inPoint: 0 }] },
      { index: 3, name: 'A4', label: 'SFX', muted: false, clips: [{ name: 'whoosh.wav', path: 'D:/SFX/whoosh.wav', start: 3, end: 4.2, inPoint: 0 }] }
    ]
  };

  var SCRIPT =
    "so i've been using play for about three months now and honestly i didn't expect much. " +
    'the first thing i noticed was how fast it is. play just gets out of the way. ' +
    "my whole team switched over in a week, and i think that says a lot. " +
    "if you're on the fence, try play for yourself. you won't go back. " +
    "we shot this whole campaign on it, the edits, the captions, everything. " +
    "that's play.";

  function demoWords() {
    var t = 0.6, out = [];
    SCRIPT.split(' ').forEach(function (w, i) {
      var d = 0.16 + w.replace(/[^a-z]/gi, '').length * 0.045;
      var p = (w === 'campaign' || w === 'fence,') ? 0.42 : 0.86 + ((i * 7) % 13) / 100;
      out.push({ t: w, s: t, e: t + d, p: Math.min(p, 0.99) });
      t += d + 0.07;
      if (/[.]$/.test(w)) t += 0.55;
    });
    return out;
  }

  function seeded(n) { var x = Math.sin(n * 999.13) * 10000; return x - Math.floor(x); }
  function strip(kind, seed) {
    var level = [], speech = [];
    for (var i = 0; i < 160; i++) {
      var r = seeded(seed * 100 + i);
      if (kind === 'dialogue') {
        var talk = (Math.sin(i / 5.5) + Math.sin(i / 2.1 + seed)) > -0.6 ? 1 : 0;
        level.push(talk ? 0.45 + r * 0.45 : 0.06 + r * 0.05);
        speech.push(talk ? 0.75 + r * 0.24 : r * 0.1);
      } else if (kind === 'music') {
        level.push(0.42 + r * 0.25); speech.push(r * 0.18);
      } else {
        var hit = i > 10 && i < 15;
        level.push(hit ? 0.7 + r * 0.2 : 0); speech.push(hit ? 0.05 : 0);
      }
    }
    return { level: level, speech: speech };
  }

  var analysis = {
    analysisId: 'demo-analysis',
    rangeStart: 0,
    rangeEnd: seq.duration,
    tracks: [
      Object.assign({ index: 0, label: 'dialogue', isDialogue: true, score: 0.91, speechSeconds: 34.2, activeSeconds: 37.6 }, strip('dialogue', 1)),
      Object.assign({ index: 1, label: 'dialogue', isDialogue: true, score: 0.84, speechSeconds: 33.1, activeSeconds: 39.4 }, strip('dialogue', 1.2)),
      Object.assign({ index: 2, label: 'music/fx', isDialogue: false, score: 0.06, speechSeconds: 2.1, activeSeconds: 46.2 }, strip('music', 3)),
      Object.assign({ index: 3, label: 'music/fx', isDialogue: false, score: 0.02, speechSeconds: 0, activeSeconds: 1.2 }, strip('sfx', 4))
    ]
  };

  var catalog = [
    { id: 'parakeet-tdt-0.6b-v2', name: 'Parakeet TDT 0.6B v2', family: 'parakeet', vendor: 'NVIDIA', languages: ['en'], sizeMB: 2470, badge: 'Best for American English', description: 'NVIDIA\u2019s English model. Very accurate, punctuated, and extremely fast on an RTX card.', installed: true },
    { id: 'parakeet-tdt-0.6b-v3', name: 'Parakeet TDT 0.6B v3', family: 'parakeet', vendor: 'NVIDIA', languages: ['en', 'fr', 'de', 'es', 'it', 'pt', 'nl', '+18'], sizeMB: 2560, badge: '25 European languages', description: 'Multilingual Parakeet. Same speed as v2, detects the language on its own. No Arabic.', installed: false },
    { id: 'whisper-large-v3', name: 'Whisper Large v3', family: 'whisper', vendor: 'OpenAI', languages: ['ar', 'en', '+97'], sizeMB: 3090, badge: 'Best for Arabic', description: 'The most accurate open model for Arabic (MSA and dialects). Slower, but your 4080 handles it.', installed: false },
    { id: 'whisper-large-v3-turbo', name: 'Whisper Large v3 Turbo', family: 'whisper', vendor: 'OpenAI', languages: ['ar', 'en', '+97'], sizeMB: 1620, badge: 'Fast multilingual', description: 'Pruned Large v3. Roughly 6x faster with a small accuracy cost. Good Arabic drafts.', installed: true },
    { id: 'distil-whisper-large-v3', name: 'Distil-Whisper Large v3', family: 'whisper', vendor: 'Hugging Face', languages: ['en'], sizeMB: 1510, badge: 'English, Whisper-style', description: 'English-only distilled Whisper. A fallback if Parakeet struggles with a voice.', installed: false },
    { id: 'whisper-medium.en', name: 'Whisper Medium (English)', family: 'whisper', vendor: 'OpenAI', languages: ['en'], sizeMB: 1530, badge: '', description: 'Mid-size English Whisper. Lighter on VRAM.', installed: false },
    { id: 'whisper-small', name: 'Whisper Small', family: 'whisper', vendor: 'OpenAI', languages: ['ar', 'en', '+97'], sizeMB: 484, badge: 'Quick tests', description: 'Small and quick. Fine for rough drafts and testing settings.', installed: false }
  ];

  var downloads = {};
  var jobs = {};
  var jobN = 0;

  function fakeJob(kind, seconds, result, steps) {
    var id = 'job' + (++jobN);
    var started = Date.now();
    jobs[id] = { id: id, kind: kind, started: started, seconds: seconds, result: result, steps: steps || ['Working'] };
    return { id: id, kind: kind, state: 'running', progress: 0 };
  }

  function jobState(id) {
    var j = jobs[id];
    if (!j) return { state: 'error', error: 'unknown job' };
    if (j.cancelled) return { id: id, state: 'cancelled' };
    var p = Math.min(1, (Date.now() - j.started) / (j.seconds * 1000));
    var step = j.steps[Math.min(j.steps.length - 1, Math.floor(p * j.steps.length))];
    if (p >= 1) {
      if (j.onDone) j.onDone();
      return { id: id, kind: j.kind, state: 'done', progress: 1, message: 'Done', result: typeof j.result === 'function' ? j.result() : j.result };
    }
    return { id: id, kind: j.kind, state: 'running', progress: p, message: step };
  }

  function delay(v, ms) { return new Promise(function (r) { setTimeout(function () { r(v); }, ms || 120); }); }

  /* ------------------------------------------------------------ backend */
  EVBackend.mock = function (method, url, body) {
    if (url === '/status') {
      return delay({ ok: true, version: '0.1.0-demo', host: 'KUM0', gpu: { cuda: true, name: 'NVIDIA GeForce RTX 4080', memory_mb: 16376 }, modelsDir: 'C:\\Users\\Arukami\\AppData\\Roaming\\Eavesdrop\\models', loaded: 'parakeet-tdt-0.6b-v2' }, 60);
    }
    if (url === '/models') {
      return delay({ models: catalog.map(function (m) {
        var d = downloads[m.id];
        var c = Object.assign({}, m);
        if (d) { var st = jobState(d); if (st.state === 'running') { c.downloading = true; c.progress = st.progress; c.jobId = d; } else if (st.state === 'done') { c.installed = true; } }
        return c;
      }) });
    }
    if (url === '/models/download') {
      var m = catalog.filter(function (x) { return x.id === body.id; })[0];
      var job = fakeJob('download', 6, { id: body.id }, ['Downloading ' + (m ? m.name : body.id)]);
      jobs[job.id].onDone = function () { if (m) m.installed = true; };
      downloads[body.id] = job.id;
      return delay(job);
    }
    if (url === '/models/delete') {
      catalog.forEach(function (x) { if (x.id === body.id) x.installed = false; });
      delete downloads[body.id];
      return delay({ ok: true });
    }
    if (url === '/models/custom') {
      catalog.push({ id: 'custom-' + body.repo.replace(/\W+/g, '-'), name: body.name || body.repo, family: 'whisper', vendor: 'Custom', languages: ['?'], sizeMB: 0, badge: 'Custom', description: body.repo, installed: false, custom: true });
      return delay({ ok: true });
    }
    if (url === '/analyze') {
      return delay(fakeJob('analyze', 2.4, analysis, ['Decoding A1 · Lav', 'Decoding A2 · Boom', 'Decoding A3 · Music bed', 'Listening for voices']));
    }
    if (url === '/transcribe') {
      return delay(fakeJob('transcribe', 4.5, function () {
        return { language: body.language === 'auto' ? 'en' : body.language, model: body.model, words: demoWords(), duration: seq.duration, rangeStart: 0, device: 'cuda' };
      }, ['Mixing dialogue tracks', 'Finding speech', 'Loading ' + body.model, 'Transcribing', 'Transcribing', 'Aligning words']));
    }
    if (url === '/mogrt/inspect') {
      var name = String(body.path).split(/[\\/]/).pop();
      return delay({
        name: name.replace(/\.mogrt$/i, ''),
        aspect: /9.?16/i.test(name) ? '9x16' : /1.?x.?1|square/i.test(name) ? '1x1' : '16x9',
        width: 1080, height: 1920,
        params: [{ name: 'Text', type: 'text' }, { name: 'Line 2', type: 'text' }, { name: 'Fill Color', type: 'color' }, { name: 'Stroke Width', type: 'slider' }],
        thumbnail: null
      });
    }
    var m2 = url.match(/^\/jobs\/([^/]+)(\/cancel)?$/);
    if (m2) {
      if (m2[2]) { if (jobs[m2[1]]) jobs[m2[1]].cancelled = true; return delay({ ok: true }); }
      return delay(jobState(m2[1]), 30);
    }
    if (url === '/shutdown') return delay({ ok: true });
    return Promise.reject(new Error('demo: no route ' + url));
  };

  /* ---------------------------------------------------------------- host */
  var timeline = {}; // trackIndex -> [{nodeId, s, e, text}]
  var selected = null;

  var demoProps = [
    { name: 'Characters Per Line', type: 'number', value: 20, min: 0, max: 100 },
    { name: 'Text', type: 'text', value: { textEditValue: "And Schatzy, Let's", fontEditValue: ['Inter-Bold'], fontSizeEditValue: [90] } },
    { name: 'Animation', type: 'checkbox', value: true },
    { name: 'Fit in Title Safe', type: 'checkbox', value: true },
    { name: 'OFFSET', type: 'group' },
    { name: 'Offset', type: 'vector', value: [0, 0] },
    { name: 'Size', type: 'vector', value: [100, 100] },
    { name: 'ALIGN', type: 'group' },
    { name: 'Paragraph Alignment', type: 'dropdown', value: 1 },
    { name: 'Show Anchor Point', type: 'checkbox', value: false },
    { name: 'Anchor X', type: 'number', value: 50, min: 0, max: 100 },
    { name: 'Anchor Y', type: 'number', value: 50, min: 0, max: 100 },
    { name: 'SPACING', type: 'group' },
    { name: 'Line Spacing', type: 'number', value: 0, min: -100, max: 100 },
    { name: 'Word Spacing', type: 'number', value: 0, min: -100, max: 100 },
    { name: 'Character Spacing', type: 'number', value: 2, min: -100, max: 100 },
    { name: 'FILL / STROKE', type: 'group' },
    { name: 'Fill Color', type: 'color', value: [255, 255, 255, 255] },
    { name: 'Highlight Color', type: 'color', value: [255, 47, 139, 255] },
    { name: 'Stroke Color', type: 'color', value: [255, 0, 0, 0] },
    { name: 'Stroke Width', type: 'number', value: 8, min: 0, max: 100 },
    { name: 'EFFECT CONTROLS', type: 'group' },
    { name: 'Shadow Color', type: 'color', value: [255, 0, 0, 0] },
    { name: 'Shadow Angle', type: 'number', value: -45 },
    { name: 'Shadow Distance', type: 'number', value: 5, min: 0, max: 1000 },
    { name: 'Random Rotation', type: 'number', value: 50, min: 0, max: 100 },
    { name: 'Bounce Delay', type: 'number', value: 3, min: 0, max: 12 }
  ];

  EVHost.mock = function (fn, a) {
    switch (fn) {
      case 'ping': return delay({ version: 'demo' });
      case 'getSequenceInfo':
        seq.videoTracks.forEach(function (t) { t.mogrtCount = (timeline[t.index] || []).length; });
        return delay(JSON.parse(JSON.stringify(seq)));
      case 'setPlayhead': seq.playhead = a.seconds; return delay({ ok: true }, 20);
      case 'addVideoTrack':
        seq.videoTracks.push({ index: seq.videoTracks.length, name: 'V' + (seq.videoTracks.length + 1), clipCount: 0, mogrtCount: 0 });
        return delay({ index: seq.videoTracks.length - 1 });
      case 'insertCaptions':
        var tr = (timeline[a.trackIndex] = timeline[a.trackIndex] || []);
        var created = a.items.map(function (it) {
          var rec = { c: it.c, nodeId: 'demo-node-' + (++nodeSeq), s: it.s, e: it.e, text: it.text };
          tr.push(rec);
          return rec;
        });
        return delay({ created: created, errors: [], report: { copied: Math.max(0, created.length - 1), imported: created.length ? 1 : 0, fastOff: '' } }, 90);
      case 'updateCaptions':
        var items = timeline[a.trackIndex] || [];
        var updated = [], missing = [];
        a.items.forEach(function (it) {
          var hit = items.filter(function (x) { return x.nodeId === it.nodeId; })[0];
          if (hit) { hit.text = it.text; updated.push(it.nodeId); } else missing.push(it.nodeId);
        });
        return delay({ updated: updated, missing: missing }, 160);
      case 'clearTrackRange':
        var before = (timeline[a.trackIndex] || []).length;
        timeline[a.trackIndex] = (timeline[a.trackIndex] || []).filter(function (x) { return x.e <= a.rangeStart || x.s >= a.rangeEnd; });
        return delay({ removed: before - timeline[a.trackIndex].length });
      case 'readSelectedMogrt':
        selected = { name: '9-16 Comic Subtitles', trackIndex: 2, nodeId: 'demo-node-1001', props: JSON.parse(JSON.stringify(demoProps)) };
        return delay(selected);
      case 'applyProps':
        var n = a.target === 'selected' ? 1 : (timeline[a.trackIndex] || []).length || 37;
        return delay({ applied: n, failed: 0 }, 300);
      case 'readTrackCaptions':
        var cues = (timeline[a.trackIndex] || []).map(function (x) { return { s: x.s, e: x.e, text: x.text, nodeId: x.nodeId }; });
        return delay({ cues: cues });
      case 'importCaptionTrack': return delay({ ok: true });
      case 'deleteNode':
        Object.keys(timeline).forEach(function (k) { timeline[k] = timeline[k].filter(function (x) { return x.nodeId !== a.nodeId; }); });
        return delay({ ok: true });
      default: return Promise.reject(new Error('demo host: ' + fn));
    }
  };

  /* --------------------------------------------- seed library & presets */
  DEMO.seed = function (store) {
    if (store.get('demoSeeded', false)) return;
    store.set('library', {
      activeId: 'st_comic',
      styles: [
        { id: 'st_comic', name: 'Comic Subtitles', client: 'The Oaks', variants: {
          '16x9': { file: '16-9 Comic Subtitles.mogrt', path: 'demo/16-9 Comic Subtitles.mogrt', params: [{ name: 'Text', type: 'text' }] },
          '1x1': { file: '1-1 Comic Subtitles.mogrt', path: 'demo/1-1 Comic Subtitles.mogrt', params: [{ name: 'Text', type: 'text' }] },
          '9x16': { file: '9-16 Comic Subtitles.mogrt', path: 'demo/9-16 Comic Subtitles.mogrt', params: [{ name: 'Text', type: 'text' }] } }, defaults: {} },
        { id: 'st_clean', name: 'ELLIE Clean Lower', client: 'Citizens Alliance', variants: {
          '16x9': { file: 'ELLIE Clean 16x9.mogrt', path: 'demo/ELLIE Clean 16x9.mogrt', params: [{ name: 'Line 1', type: 'text' }, { name: 'Line 2', type: 'text' }] } }, defaults: {} },
        { id: 'st_karaoke', name: 'Karaoke Pop', client: '', variants: {
          '9x16': { file: 'Karaoke Pop 9x16.mogrt', path: 'demo/Karaoke Pop 9x16.mogrt', params: [{ name: 'Text', type: 'text' }] } }, defaults: {} }
      ]
    });
    store.set('presets', [
      { id: 'p1', client: 'The Oaks', name: 'Play Pretty · bounce', styleId: 'st_comic', aspect: '9x16', props: demoProps.slice(0, 3), created: '2026-12-01' },
      { id: 'p2', client: 'The Oaks', name: 'Play Pretty · calm', styleId: 'st_comic', aspect: '16x9', props: demoProps.slice(0, 3), created: '2026-12-02' },
      { id: 'p3', client: 'Citizens Alliance', name: 'CA Doc · white', styleId: 'st_clean', aspect: '16x9', props: demoProps.slice(0, 3), created: '2026-12-04' }
    ]);
    store.set('rules', [
      { id: 'r1', find: 'i', replace: 'I', caseSensitive: true, wholeWord: true, enabled: true },
      { id: 'r2', find: "i've", replace: "I've", caseSensitive: true, wholeWord: true, enabled: true },
      { id: 'r3', find: "i didn't", replace: "I didn't", caseSensitive: true, wholeWord: true, enabled: false }
    ]);
    store.set('demoSeeded', true);
  };

  DEMO.preload = function (app) {
    // Show the panel mid-job: dialogue already detected, transcript ready, captions placed.
    app.state.analysis = analysis;
    var T = EVT.create(demoWords(), { sequenceId: seq.id, sequenceName: seq.name, language: 'en', model: 'parakeet-tdt-0.6b-v2' });
    EVT.buildCaptions(T, app.captionOpts());
    var tr = (timeline[2] = []);
    var items = T.captions.map(function (c) {
      var rec = { c: c.id, nodeId: 'demo-node-' + (++nodeSeq), s: c.s, e: c.e, text: EVT.captionLines(T, c.id, app.captionOpts())[0] };
      tr.push(rec);
      return rec;
    });
    EVT.bind(T, { trackIndex: 2, styleId: 'st_comic', aspect: '9x16', mogrtPath: 'demo/9-16 Comic Subtitles.mogrt', items: items });
    // pretend the editor deleted caption 4 in Premiere
    var gone = items[3];
    timeline[2] = tr.filter(function (x) { return x !== gone; });
    return T;
  };

  DEMO.sequence = seq;
})();
