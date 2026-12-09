/*
 * Eavesdrop panel controller.
 * Views: Listen · Transcript · Captions · Library · Style · Models
 */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var Store = window.EVStore, Host = window.EVHost, Backend = window.EVBackend, X = window.EVT;

  /* ============================================================ STATE */

  var DEFAULT_SETTINGS = {
    view: 'listen',
    source: 'auto',
    range: 'inout',
    model: 'parakeet-tdt-0.6b-v2',
    language: 'en',
    device: 'gpu',
    hints: '',
    vad: { mode: 'auto', threshold: 0.5, minSpeechMs: 250, minSilenceMs: 100, padMs: 30, overlapS: 0.1 },
    cap: {
      chars: { landscape: 42, portrait: 20, square: 28 },
      charTab: null,
      lines: 1,
      line1Field: '',
      line2Field: '',
      singleWord: false,
      captionTrack: true,
      fastPlace: true,
      pauseSplit: 0.6,
      maxDuration: 0,
      removeGaps: true,
      removePunctuation: false,
      removeLineBreaks: true,
      caseMode: 'asis',
      presetId: '',
      aspect: null
    },
    createTarget: 'new',
    createRange: 'inout',
    updateTarget: '',
    updateRange: 'inout',
    find: { caseSensitive: false, wholeWord: true, regex: false },
    txView: 'lines',
    trackSel: {},
    dropFolder: '', // '' = Documents\Eavesdrop MOGRTs
    dropSubfolders: true
  };

  var state = {
    settings: merge(DEFAULT_SETTINGS, Store.get('settings', {})),
    seq: null,
    analysis: null,
    T: null,
    library: Store.get('library', { activeId: null, styles: [] }),
    presets: Store.get('presets', []),
    rules: Store.get('rules', []),
    models: [],
    backend: { online: false, gpu: null },
    sel: null,
    find: { matches: [], cur: -1 },
    busy: null // {label, cancelled}
  };

  function merge(a, b) {
    var out = Array.isArray(a) ? a.slice() : {};
    Object.keys(a).forEach(function (k) { out[k] = a[k]; });
    Object.keys(b || {}).forEach(function (k) {
      if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object') out[k] = merge(a[k], b[k]);
      else out[k] = b[k];
    });
    return out;
  }

  var saveSettings = debounce(function () { Store.set('settings', state.settings); }, 250);
  function saveLibrary() { Store.set('library', state.library); }
  function savePresets() { Store.set('presets', state.presets); }
  function saveRules() { Store.set('rules', state.rules); }
  var saveTranscript = debounce(function () {
    if (state.T && state.seq) Store.set(Store.transcriptKey(state.seq.id), state.T);
  }, 400);

  function debounce(fn, ms) {
    var t = null;
    return function () { var args = arguments; clearTimeout(t); t = setTimeout(function () { fn.apply(null, args); }, ms); };
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ========================================================= UI HELPERS */

  var toastTimer = null;
  function toast(msg, kind) {
    var el = $('#toast');
    el.className = 'toast show ' + (kind || '');
    el.innerHTML = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast'; }, kind === 'warn' ? 6000 : 3800);
  }

  function status(msg, busy) {
    $('#statusMsg').innerHTML = msg;
    $('#statusSq').classList.toggle('busy', !!busy);
    $('#stStatus').textContent = busy ? 'WORKING' : 'IDLE';
  }

  function fail(e) {
    console.error(e);
    var msg = e && e.message ? e.message : String(e);
    if (msg === 'Stopped') { toast('Stopped.', 'warn'); status('Stopped.'); return; }
    toast('<b>Something went wrong.</b> ' + esc(msg), 'warn');
    status('Problem: ' + esc(msg));
  }

  function setBusy(label) {
    state.busy = label ? { label: label, cancelled: false } : null;
    $('#btnStop').disabled = !label;
    $('#miniStop').disabled = !label;
    $('#topDot').className = 'dot ' + (label ? 'busy' : state.backend.online ? 'on' : 'off');
    if (label) status(esc(label) + '…', true);
    return state.busy;
  }

  function modal(title, body, buttons, opts) {
    $('#modalTitle').textContent = title;
    var b = $('#modalBody');
    b.innerHTML = '';
    if (typeof body === 'string') b.innerHTML = body; else if (body) b.appendChild(body);
    var f = $('#modalFoot');
    f.innerHTML = '';
    if (opts && opts.footLeft) f.appendChild(opts.footLeft);
    var sp = document.createElement('span'); sp.className = 'sp'; f.appendChild(sp);
    (buttons || [{ label: 'Close' }]).forEach(function (btn) {
      var el = document.createElement('button');
      el.className = 'btn ' + (btn.cls || '');
      el.textContent = btn.label;
      el.onclick = function () {
        var keep = btn.onClick ? btn.onClick() : false;
        if (keep !== true) closeModal();
      };
      f.appendChild(el);
    });
    $('#modal').classList.add('open');
    $('.modal-box').style.maxWidth = (opts && opts.width) || '';
  }
  function closeModal() { $('#modal').classList.remove('open'); }

  function confirmBox(title, html, okLabel, okCls) {
    return new Promise(function (resolve) {
      modal(title, '<p style="font-size:14px;color:var(--text-2);line-height:1.55">' + html + '</p>', [
        { label: 'Cancel', cls: 'ghost', onClick: function () { resolve(false); } },
        { label: okLabel || 'OK', cls: okCls || 'red', onClick: function () { resolve(true); } }
      ]);
    });
  }

  function promptBox(title, fields, okLabel) {
    return new Promise(function (resolve) {
      var wrap = document.createElement('div');
      fields.forEach(function (f) {
        var d = document.createElement('div');
        d.className = 'field';
        var listId = f.options ? 'dl_' + f.key : '';
        d.innerHTML = '<label>' + esc(f.label) + '</label><input class="input" data-k="' + f.key + '" value="' + esc(f.value || '') + '" placeholder="' + esc(f.placeholder || '') + '"' + (listId ? ' list="' + listId + '"' : '') + '>' +
          (listId ? '<datalist id="' + listId + '">' + f.options.map(function (o) { return '<option value="' + esc(o) + '">'; }).join('') + '</datalist>' : '') +
          (f.hint ? '<div class="hint">' + esc(f.hint) + '</div>' : '');
        wrap.appendChild(d);
      });
      modal(title, wrap, [
        { label: 'Cancel', cls: 'ghost', onClick: function () { resolve(null); } },
        { label: okLabel || 'Save', cls: 'red', onClick: function () {
          var out = {};
          $$('input', wrap).forEach(function (i) { out[i.dataset.k] = i.value.trim(); });
          resolve(out);
        } }
      ]);
      setTimeout(function () { var i = $('input', wrap); if (i) i.focus(); }, 30);
    });
  }

  function barcode(svg) {
    var code = svg.getAttribute('data-code') || 'EAVESDROP';
    var x = 0, h = 0, bars = '';
    for (var i = 0; i < code.length * 3; i++) {
      var c = code.charCodeAt(i % code.length);
      h = (h * 31 + c + i) % 997;
      var w = 1 + (h % 3), gap = 1 + ((h >> 2) % 2);
      bars += '<rect x="' + x + '" y="0" width="' + w + '" height="10"/>';
      x += w + gap;
    }
    svg.setAttribute('viewBox', '0 0 ' + x + ' 10');
    svg.innerHTML = bars;
  }

  function rangeFill(input) {
    var p = (input.value - input.min) / (input.max - input.min) * 100;
    input.style.setProperty('--p', p + '%');
  }

  function fmtSecs(t) {
    t = Math.max(0, t || 0);
    var m = Math.floor(t / 60), s = Math.floor(t % 60);
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  /* ============================================================ VIEWS */

  var HERO = {
    listen: function () {
      var s = state.seq;
      return { k: 'SEQUENCE', n: s ? fmtSecs(s.duration) : '31773', t: 'DIALOGUE DETECTION ARCHIVE', s: s ? s.name + ' · ' + s.width + 'x' + s.height + ' · ' + (+s.fps).toFixed(2) + ' FPS' : 'NO SEQUENCE · OPEN ONE IN PREMIERE' };
    },
    transcript: function () {
      var st = state.T ? X.stats(state.T) : null;
      return { k: 'WORDS', n: st ? st.words : 0, t: 'TRANSCRIPT EDITOR', s: st ? st.captions + ' CAPTIONS · ' + st.edited + ' EDITED WORDS · ' + (state.T.language || '').toUpperCase() : 'NOTHING TRANSCRIBED YET' };
    },
    captions: function () {
      return { k: 'CAPTIONS', n: state.T ? state.T.captions.length : 0, t: 'CAPTION FOUNDRY', s: (activeStyle() ? activeStyle().name : 'NO STYLE') + ' · ' + currentAspect() };
    },
    library: function () {
      var n = 0; state.library.styles.forEach(function (s) { n += Object.keys(s.variants || {}).length; });
      return { k: 'MOGRTS', n: n, t: 'MOGRT LIBRARY', s: state.library.styles.length + ' STYLES · 16x9 / 1x1 / 9x16' };
    },
    style: function () {
      var clients = {}; state.presets.forEach(function (p) { clients[p.client || 'No client'] = 1; });
      return { k: 'PRESETS', n: state.presets.length, t: 'STYLE & CLIENT PRESETS', s: Object.keys(clients).length + ' CLIENTS' };
    },
    models: function () {
      var inst = state.models.filter(function (m) { return m.installed; }).length;
      return { k: 'MODELS', n: inst, t: 'LOCAL MODEL VAULT', s: state.backend.gpu && state.backend.gpu.name ? state.backend.gpu.name : 'CPU ONLY' };
    }
  };

  function go(view) {
    if (!HERO[view]) return;
    state.settings.view = view;
    saveSettings();
    $$('#nav button, #mtabs button').forEach(function (b) { b.classList.toggle('active', b.dataset.go === view); });
    $$('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + view); });
    $('#scroll').scrollTop = 0;
    renderHero();
    if (view === 'transcript') renderTranscript();
    if (view === 'captions') renderCaptions();
    if (view === 'library') renderLibrary();
    if (view === 'style') renderStyle();
    if (view === 'models') refreshModels();
  }

  function renderHero() {
    var h = HERO[state.settings.view]();
    $('#heroKicker').textContent = h.k;
    $('#heroNum').textContent = h.n;
    $('#heroTitle').textContent = h.t;
    $('#heroSub').textContent = h.s;
  }

  /* ========================================================= SEQUENCE */

  function refreshSequence(quiet) {
    return Host.call('getSequenceInfo').then(function (seq) {
      var changed = !state.seq || state.seq.id !== seq.id;
      state.seq = seq;
      if (changed) {
        var saved = Store.get(Store.transcriptKey(seq.id), null);
        state.T = saved && saved.words ? saved : (state.T && state.T.sequenceId === seq.id ? state.T : null);
        state.analysis = state.analysis && state.analysis.sequenceId === seq.id ? state.analysis : state.analysis;
      }
      renderSequence();
      if (!quiet) status('Sequence <b>' + esc(seq.name) + '</b> · ' + seq.audioTracks.length + ' audio tracks · ' + seq.videoTracks.length + ' video tracks.');
      return seq;
    }).catch(function (e) {
      state.seq = null;
      renderSequence();
      if (!quiet) fail(e);
    });
  }

  function seqRange(which) {
    var s = state.seq;
    if (!s) return [0, 0];
    var dur = Math.max(0, +s.duration || 0);
    var a = +s.inPoint, b = +s.outPoint;
    // Premiere reports unset in/out points as values far outside the sequence; treat those as "whole sequence".
    if (!(a >= 0 && a < dur)) a = 0;
    if (!(b > 0 && b <= dur)) b = dur;
    if (which === 'inout' && b > a && (a > 0.001 || b < dur - 0.001)) return [a, b];
    return [0, dur];
  }

  function aspectOfSeq() {
    var s = state.seq;
    if (!s || !s.width || !s.height) return '16x9';
    var r = s.width / s.height;
    if (r > 1.2) return '16x9';
    if (r < 0.83) return '9x16';
    return '1x1';
  }

  function currentAspect() { return state.settings.cap.aspect || aspectOfSeq(); }
  function charTabFor(aspect) { return aspect === '9x16' ? 'portrait' : aspect === '1x1' ? 'square' : 'landscape'; }

  function selectedTracks() {
    var key = state.seq ? state.seq.id : 'none';
    return state.settings.trackSel[key] || null;
  }

  function renderSequence() {
    var s = state.seq;
    $('#sideSeqName').textContent = s ? s.name : '';
    $('#miniSeq').textContent = s ? s.name + ' · ' + s.width + 'x' + s.height : 'No sequence';
    $('#miniSeq').title = s ? s.name : '';
    var labels = {};
    if (state.analysis) state.analysis.tracks.forEach(function (t) { labels[t.index] = t; });
    var side = $('#sideTracks');
    if (!s || !s.audioTracks.length) {
      side.innerHTML = '<li><span class="empty">' + (s ? 'No audio tracks' : 'No sequence open') + '</span></li>';
    } else {
      side.innerHTML = s.audioTracks.map(function (t, i) {
        var a = labels[t.index];
        var cls = a ? a.label.replace(/[^a-z]/g, '') : '';
        return '<li><span class="n">' + (i < 9 ? '0' : '') + (i + 1) + '</span><span class="nm">' + esc(t.name) +
          (t.label ? ' <em>/ ' + esc(t.label) + '</em>' : '') + '</span><span class="sq ' + cls + '" title="' + (a ? a.label : 'not analysed') + '"></span></li>';
      }).join('');
    }
    renderTracks();
    renderTrackSelects();
    renderHero();
  }

  function renderTrackSelects() {
    var s = state.seq;
    var vt = s ? s.videoTracks : [];
    var opts = vt.map(function (t) {
      return '<option value="' + t.index + '">' + esc(t.name) + (t.mogrtCount ? ' · ' + t.mogrtCount + ' MOGRTs' : t.clipCount ? ' · ' + t.clipCount + ' clips' : ' · empty') + '</option>';
    }).join('');
    var bindTrack = state.T && state.T.binding ? String(state.T.binding.trackIndex) : '';
    $('#createTarget').innerHTML = '<option value="new">New Track</option>' + opts;
    $('#createTarget').value = state.settings.createTarget === 'new' || !vt.length ? 'new' : state.settings.createTarget;
    if (!$('#createTarget').value) $('#createTarget').value = 'new';
    $('#updateTarget').innerHTML = opts || '<option value="">No video tracks</option>';
    $('#updateTarget').value = bindTrack || state.settings.updateTarget || (vt.length ? String(vt[vt.length - 1].index) : '');
    $('#readTrackSelect').innerHTML = opts;
    $('#syncTrack').innerHTML = opts;
    $('#syncTrack').value = state.sel ? String(state.sel.trackIndex) : bindTrack || (vt.length ? String(vt[vt.length - 1].index) : '');
    if (bindTrack) $('#readTrackSelect').value = bindTrack;
  }

  /* =========================================================== LISTEN */

  function renderTracks() {
    var s = state.seq;
    var list = $('#trackList');
    $('#trackCount').textContent = (s ? s.audioTracks.length : 0) + ' TRACKS';
    if (!s || !s.audioTracks.length) {
      list.innerHTML = '<div class="tx-empty">' + (s ? 'This sequence has no audio tracks' : 'Open a sequence in Premiere, then press Refresh') + '</div>';
      return;
    }
    var a = {};
    if (state.analysis) state.analysis.tracks.forEach(function (t) { a[t.index] = t; });
    var sel = selectedTracks();
    list.innerHTML = '';
    s.audioTracks.forEach(function (t) {
      var r = a[t.index];
      var on = sel ? sel.indexOf(t.index) >= 0 : (r ? r.isDialogue : !t.muted);
      var row = document.createElement('div');
      row.className = 'track' + (on ? '' : ' off');
      var label = r ? r.label : (t.muted ? 'muted' : 'not heard');
      var cls = r ? r.label.replace(/[^a-z]/g, '') : 'silent';
      row.innerHTML =
        '<label class="opt"><input type="checkbox" ' + (on ? 'checked' : '') + '><span class="box"></span></label>' +
        '<span class="tid">' + esc(t.name) + '</span>' +
        '<span class="tname">' + esc(t.label || (t.clips[0] ? t.clips[0].name : '')) + '<small>' + t.clips.length + ' CLIP' + (t.clips.length === 1 ? '' : 'S') + (t.muted ? ' · MUTED' : '') + '</small></span>' +
        '<span><span class="chip ' + cls + '">' + esc(label) + '</span></span>' +
        '<canvas width="400" height="52"></canvas>' +
        '<span class="pct">' + (r ? Math.round(r.score * 100) + '%' : '—') + '</span>';
      $('input', row).onchange = function (ev) {
        var cur = (selectedTracks() || s.audioTracks.filter(function (x) {
          var rr = a[x.index]; return rr ? rr.isDialogue : !x.muted;
        }).map(function (x) { return x.index; })).slice();
        var i = cur.indexOf(t.index);
        if (ev.target.checked && i < 0) cur.push(t.index);
        if (!ev.target.checked && i >= 0) cur.splice(i, 1);
        state.settings.trackSel[s.id] = cur;
        saveSettings();
        row.classList.toggle('off', !ev.target.checked);
      };
      list.appendChild(row);
      drawStrip($('canvas', row), r);
    });
  }

  function drawStrip(cv, r) {
    var ctx = cv.getContext('2d');
    var W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#262626';
    ctx.fillRect(0, H / 2 - 0.5, W, 1);
    if (!r || !r.level) return;
    var n = r.level.length, bw = W / n;
    for (var i = 0; i < n; i++) {
      var lv = r.level[i], sp = r.speech[i] || 0;
      var h = Math.max(1, lv * (H - 4));
      ctx.fillStyle = sp > 0.5 ? '#e8432d' : sp > 0.25 ? '#8f3a2c' : '#4a4743';
      ctx.fillRect(i * bw + 0.5, (H - h) / 2, Math.max(1, bw - 1.2), h);
    }
  }

  function analyze() {
    if (!state.seq) return refreshSequence().then(function (s) { if (s) return analyze(); });
    var job = setBusy('Listening to every audio track');
    var range = seqRange(state.settings.range);
    showJob(true, 0, 'Decoding audio');
    return Backend.ensure().then(function () {
      return Backend.run('/analyze', {
        sequenceId: state.seq.id,
        rangeStart: range[0],
        rangeEnd: range[1],
        tracks: state.seq.audioTracks.map(function (t) { return { index: t.index, name: t.name, muted: t.muted, clips: t.clips }; })
      }, function (j) { showJob(true, j.progress, j.message); }, job);
    }).then(function (res) {
      res.sequenceId = state.seq.id;
      state.analysis = res;
      delete state.settings.trackSel[state.seq.id];
      saveSettings();
      renderSequence();
      var d = res.tracks.filter(function (t) { return t.isDialogue; }).map(function (t) { return trackName(t.index); });
      status(d.length ? 'Dialogue found on <b>' + d.join(', ') + '</b>.' : 'No clear dialogue found. Tick the tracks you want manually.');
      toast(d.length ? 'Dialogue on <b>' + d.join(', ') + '</b>' : 'No clear dialogue. Pick tracks by hand.', d.length ? 'ok' : 'warn');
    }).catch(fail).then(function () { setBusy(null); showJob(false); });
  }

  function trackName(i) {
    var t = state.seq && state.seq.audioTracks.filter(function (x) { return x.index === i; })[0];
    return t ? t.name : 'A' + (i + 1);
  }

  function showJob(on, p, msg) {
    $('#jobBox').classList.toggle('hide', !on);
    if (!on) return;
    $('#jobBar i').style.width = Math.round((p || 0) * 100) + '%';
    $('#jobMsg').textContent = msg || 'Working';
    $('#jobPct').textContent = Math.round((p || 0) * 100) + '%';
  }

  function transcribe() {
    var s = state.settings;
    var model = state.models.filter(function (m) { return m.id === s.model; })[0];
    if (state.models.length && model && !model.installed) {
      toast('Download <b>' + esc(model.name) + '</b> first (Models tab).', 'warn');
      go('models');
      return Promise.resolve();
    }
    var pre = state.seq ? Promise.resolve(state.seq) : refreshSequence();
    return pre.then(function (seq) {
      if (!seq) return;
      var needAnalysis = !state.analysis || state.analysis.sequenceId !== seq.id;
      return (needAnalysis && !selectedTracks() ? analyze() : Promise.resolve()).then(function () {
        var sel = selectedTracks() || (state.analysis ? state.analysis.tracks.filter(function (t) { return t.isDialogue; }).map(function (t) { return t.index; }) : []);
        if (!sel.length) { toast('Tick at least one audio track to transcribe.', 'warn'); return; }
        var job = setBusy('Transcribing');
        var range = seqRange(s.range);
        showJob(true, 0, 'Starting engine');
        return Backend.ensure().then(function () {
          return Backend.run('/transcribe', {
            sequenceId: seq.id,
            analysisId: state.analysis ? state.analysis.analysisId : null,
            rangeStart: range[0],
            rangeEnd: range[1],
            trackIndexes: sel,
            tracks: seq.audioTracks.filter(function (t) { return sel.indexOf(t.index) >= 0; }).map(function (t) { return { index: t.index, name: t.name, clips: t.clips }; }),
            model: s.model,
            language: s.language,
            device: s.device,
            hints: s.hints,
            vad: s.vad
          }, function (j) { showJob(true, j.progress, j.message); }, job);
        }).then(function (res) {
          var T = X.create(res.words, { sequenceId: seq.id, sequenceName: seq.name, language: res.language, model: res.model || s.model, range: range });
          var fixed = X.applyRules(T, state.rules);
          X.buildCaptions(T, captionOpts());
          var prev = state.T;
          if (prev && prev.binding) T.previousBinding = prev.binding; // keep the old layer reachable for Start Over
          state.T = T;
          saveTranscript();
          var st = X.stats(T);
          status('Transcribed <b>' + st.words + '</b> words into <b>' + st.captions + '</b> captions' + (fixed ? ' · ' + fixed + ' rule fixes' : '') + ' (' + esc(res.language || '') + ', ' + esc(res.device || '') + ').');
          toast('Transcript ready: ' + st.captions + ' captions', 'ok');
          go('transcript');
        });
      }).catch(fail).then(function () { setBusy(null); showJob(false); });
    });
  }

  function captionOpts() {
    var c = state.settings.cap;
    var tab = charTabFor(currentAspect());
    return X.withDefaults({
      maxChars: c.chars[tab] || 42,
      lines: c.lines,
      maxDuration: c.maxDuration,
      pauseSplit: c.pauseSplit,
      singleWord: c.singleWord,
      removeGaps: c.removeGaps,
      removePunctuation: c.removePunctuation,
      removeLineBreaks: c.removeLineBreaks,
      caseMode: c.caseMode
    });
  }

  function loadCaptionFile() {
    var p = $('#captionFilePath').value;
    if (!p) return toast('Pick an .srt or .vtt file first.', 'warn');
    try {
      var text = Store.readText(p);
      var cues = X.parseSubtitles(text || '');
      if (!cues.length) return toast('No captions found in that file.', 'warn');
      state.T = X.fromCues(cues, { sequenceId: state.seq && state.seq.id, sequenceName: state.seq && state.seq.name, model: 'file' });
      saveTranscript();
      toast(cues.length + ' captions loaded', 'ok');
      go('transcript');
    } catch (e) { fail(e); }
  }

  function readTrack() {
    var idx = +$('#readTrackSelect').value;
    setBusy('Reading caption track');
    Host.call('readTrackCaptions', { trackIndex: idx, textParam: state.settings.cap.line1Field }).then(function (res) {
      if (!res.cues.length) { toast('No MOGRTs with text found on that track.', 'warn'); return; }
      var T = X.fromCues(res.cues, { sequenceId: state.seq.id, sequenceName: state.seq.name, model: 'track' });
      X.bind(T, { trackIndex: idx, styleId: state.library.activeId, aspect: currentAspect(), items: T.captions.map(function (c, i) {
        return { c: c.id, nodeId: res.cues[i].nodeId, s: c.s, e: c.e, text: res.cues[i].text };
      }) });
      state.T = T;
      saveTranscript();
      toast(res.cues.length + ' captions read and linked', 'ok');
      go('transcript');
    }).catch(fail).then(function () { setBusy(null); });
  }

  /* ======================================================= TRANSCRIPT */

  function renderTranscript() {
    var T = state.T;
    var list = $('#txList');
    renderRules();
    updateDock();
    if (!T || !T.captions.length) {
      list.innerHTML = '<div class="tx-empty">No transcript yet. Go to Listen and transcribe a sequence.</div>';
      return;
    }
    computeFind();
    var fps = state.seq ? state.seq.fps : 30;
    var bound = {};
    if (T.binding) T.binding.items.forEach(function (it) { bound[it.c] = it; });
    var plan = {};
    X.applyPlan(T, captionOpts()).forEach(function (p) { plan[p.c] = p; });
    var onlyChanged = $('#txOnlyChanged').checked;
    var frag = document.createDocumentFragment();

    if (state.settings.txView === 'paragraphs') {
      paragraphs(T).forEach(function (ids, k) {
        var first = X.captionById(T, ids[0]), last = X.captionById(T, ids[ids.length - 1]);
        var text = ids.map(function (id) { return X.captionRawText(T, id); }).join(' ');
        var dirty = ids.some(function (id) { return plan[id] && plan[id].changed; });
        if (onlyChanged && !dirty) return;
        var row = document.createElement('div');
        row.className = 'tx-row para' + (dirty ? ' dirty' : '');
        row.innerHTML = '<span class="num">¶' + (k + 1) + '</span><span class="tc" data-t="' + first.s + '">' + X.timecode(first.s, fps) + '<small>' + X.timecode(last.e, fps) + '</small></span>' +
          '<div class="txt" contenteditable="true" spellcheck="true" dir="auto">' + highlight(text, null) + '</div><span class="flag"></span>';
        var txt = $('.txt', row);
        txt.dataset.orig = text;
        txt.addEventListener('blur', function () { commitParagraph(ids, txt); });
        bindEditKeys(txt);
        frag.appendChild(row);
      });
    } else {
      T.captions.forEach(function (c) {
        var b = bound[c.id];
        var p = plan[c.id];
        var dirty = p && p.changed;
        var missing = b && b.missing;
        if (onlyChanged && !dirty) return;
        var raw = X.captionRawText(T, c.id);
        var row = document.createElement('div');
        row.className = 'tx-row' + (dirty ? ' dirty' : '') + (missing ? ' missing' : '');
        row.dataset.c = c.id;
        row.title = missing ? 'This caption was deleted in Premiere. Apply leaves it deleted; Start Over brings it back.' : '';
        row.innerHTML = '<span class="num">' + (c.n < 10 ? '00' : c.n < 100 ? '0' : '') + c.n + '</span>' +
          '<span class="tc" data-t="' + c.s + '">' + X.timecode(c.s, fps) + '<small>' + X.timecode(c.e, fps) + '</small></span>' +
          '<div class="txt" contenteditable="true" spellcheck="true" dir="auto">' + highlight(raw, c.id) + '</div><span class="flag" title="' + (dirty ? 'Changed since last Apply' : missing ? 'Deleted in Premiere' : '') + '"></span>';
        var txt = $('.txt', row);
        txt.dataset.orig = raw;
        txt.addEventListener('focus', function () { txt.textContent = X.captionRawText(state.T, c.id); });
        txt.addEventListener('blur', function () { commitCaption(c.id, txt); });
        bindEditKeys(txt);
        frag.appendChild(row);
      });
    }
    list.innerHTML = '';
    list.appendChild(frag);
    $$('.tc', list).forEach(function (el) {
      el.onclick = function () { Host.call('setPlayhead', { seconds: +el.dataset.t }).catch(fail); };
    });
    renderHero();
  }

  function paragraphs(T) {
    var out = [], cur = [];
    T.captions.forEach(function (c, i) {
      var prev = T.captions[i - 1];
      var raw = prev ? X.captionRawText(T, prev.id) : '';
      if (prev && (c.s - prev.e > 1.2 || (cur.length >= 4 && /[.!?\u061F]$/.test(raw)) || cur.length >= 10)) { out.push(cur); cur = []; }
      cur.push(c.id);
    });
    if (cur.length) out.push(cur);
    return out;
  }

  function highlight(raw, capId) {
    var f = state.find;
    var q = $('#findInput').value;
    if (q && f.matches.length) {
      var ms = f.matches.map(function (m, i) { return { m: m, i: i }; }).filter(function (x) { return capId == null ? false : x.m.capId === capId; });
      if (ms.length) {
        var out = '', pos = 0;
        ms.forEach(function (x) {
          out += esc(raw.slice(pos, x.m.index)) + '<mark class="' + (x.i === f.cur ? 'cur' : '') + '">' + esc(raw.substr(x.m.index, x.m.length)) + '</mark>';
          pos = x.m.index + x.m.length;
        });
        return out + esc(raw.slice(pos));
      }
    }
    if ($('#txLowConf').checked && capId && state.T) {
      return X.wordsOf(state.T, capId).map(function (w) {
        return w.p != null && w.p < 0.5 && !w.edited ? '<span class="w low" title="Unsure (' + Math.round(w.p * 100) + '%)">' + esc(w.t) + '</span>' : esc(w.t);
      }).join(' ');
    }
    return esc(raw);
  }

  function bindEditKeys(txt) {
    txt.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); txt.blur(); }
      if (e.key === 'Escape') { txt.textContent = txt.dataset.orig; txt.blur(); }
    });
    txt.addEventListener('paste', function (e) {
      e.preventDefault();
      var t = (e.clipboardData || window.clipboardData).getData('text');
      document.execCommand('insertText', false, t.replace(/\s+/g, ' '));
    });
  }

  function commitCaption(capId, el) {
    var text = el.textContent.replace(/\s+/g, ' ').trim();
    if (X.editCaption(state.T, capId, text)) {
      X.timeCaptions(state.T, captionOpts());
      saveTranscript();
      refreshRow(capId);
    } else {
      el.innerHTML = highlight(X.captionRawText(state.T, capId), capId);
    }
  }

  function commitParagraph(ids, el) {
    var text = el.textContent.replace(/\s+/g, ' ').trim();
    if (X.editParagraph(state.T, ids, text)) {
      X.timeCaptions(state.T, captionOpts());
      saveTranscript();
      renderTranscript();
    }
  }

  function refreshRow(capId) {
    var row = $('.tx-row[data-c="' + capId + '"]');
    if (!row) return renderTranscript();
    var p = X.applyPlan(state.T, captionOpts()).filter(function (x) { return x.c === capId; })[0];
    row.classList.toggle('dirty', !!(p && p.changed));
    var raw = X.captionRawText(state.T, capId);
    var txt = $('.txt', row);
    txt.dataset.orig = raw;
    if (document.activeElement !== txt) txt.innerHTML = highlight(raw, capId);
    updateDock();
  }

  function updateDock() {
    var T = state.T;
    var n = T ? X.dirtyCount(T) : 0;
    var badge = $('#badgeDirty');
    badge.textContent = n;
    badge.classList.toggle('hide', !n);
    $('#badgeDirty2').textContent = n;
    $('#badgeDirty2').classList.toggle('hide', !n);
    var info = $('#dockInfo');
    if (!T) { info.innerHTML = 'No transcript'; return; }
    if (!T.binding) { info.innerHTML = T.captions.length + ' captions · <b>not placed yet</b> · use Start Over or Captions → Add MOGRTs'; return; }
    var missing = T.binding.items.filter(function (i) { return i.missing; }).length;
    info.innerHTML = 'Linked to <b style="color:var(--text)">V' + (T.binding.trackIndex + 1) + '</b> · ' + T.binding.items.length + ' MOGRTs' +
      (missing ? ' · ' + missing + ' deleted' : '') + ' · <b>' + n + '</b> to update';
  }

  /* ------------------------------------------------------ find / replace */

  function findOpts() {
    var f = state.settings.find;
    return { caseSensitive: f.caseSensitive, wholeWord: f.wholeWord, regex: f.regex, preserveCase: !f.caseSensitive };
  }

  function computeFind() {
    var q = $('#findInput').value;
    var f = state.find;
    f.matches = q && state.T ? X.findAll(state.T, q, findOpts()) : [];
    if (f.cur >= f.matches.length) f.cur = f.matches.length - 1;
    if (f.cur < 0 && f.matches.length) f.cur = 0;
    $('#findCount').textContent = (f.matches.length ? f.cur + 1 : 0) + ' / ' + f.matches.length;
    var invalid = q && state.settings.find.regex && !X.buildRegex(q, findOpts());
    $('#findInput').style.borderColor = invalid ? 'var(--red)' : '';
  }

  var onFindInput = debounce(function () { state.find.cur = 0; renderTranscript(); scrollToMatch(); }, 160);

  function stepFind(d) {
    var f = state.find;
    if (!f.matches.length) return;
    f.cur = (f.cur + d + f.matches.length) % f.matches.length;
    renderTranscript();
    scrollToMatch();
  }

  function scrollToMatch() {
    var m = state.find.matches[state.find.cur];
    if (!m) return;
    var row = $('.tx-row[data-c="' + m.capId + '"]');
    if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function replaceOne() {
    var m = state.find.matches[state.find.cur];
    if (!m) return;
    X.replaceOne(state.T, m, $('#findInput').value, $('#replaceInput').value, findOpts());
    X.timeCaptions(state.T, captionOpts());
    saveTranscript();
    renderTranscript();
    scrollToMatch();
  }

  function replaceAll() {
    var q = $('#findInput').value;
    if (!q || !state.T) return;
    var n = X.replaceAll(state.T, q, $('#replaceInput').value, findOpts());
    X.timeCaptions(state.T, captionOpts());
    saveTranscript();
    renderTranscript();
    toast(n ? 'Replaced <b>' + n + '</b> × “' + esc(q) + '”. Press Apply to update the captions.' : 'Nothing to replace.', n ? 'ok' : 'warn');
  }

  /* ------------------------------------------------------------- rules */

  function renderRules() {
    $('#rulesCount').textContent = state.rules.filter(function (r) { return r.enabled !== false; }).length;
    var box = $('#rulesList');
    box.innerHTML = state.rules.map(function (r, i) {
      return '<div class="rule-row" data-i="' + i + '">' +
        '<label class="opt"><input type="checkbox" data-f="enabled" ' + (r.enabled !== false ? 'checked' : '') + '><span class="box"></span></label>' +
        '<input class="input" data-f="find" value="' + esc(r.find) + '">' +
        '<span class="arr">→</span>' +
        '<input class="input" data-f="replace" value="' + esc(r.replace) + '">' +
        '<label class="opt"><input type="checkbox" data-f="caseSensitive" ' + (r.caseSensitive ? 'checked' : '') + '><span class="box"></span><span>Aa</span></label>' +
        '<button class="icon-btn" data-del="' + i + '" title="Delete rule">✕</button></div>';
    }).join('') || '<div class="muted" style="padding:6px 0 10px;font-size:12px">No rules yet. Example: <b>play</b> → <b>Plae</b>, <b>i</b> → <b>I</b>.</div>';
    $$('.rule-row[data-i]', box).forEach(function (row) {
      var r = state.rules[+row.dataset.i];
      $$('input', row).forEach(function (inp) {
        inp.onchange = function () {
          var f = inp.dataset.f;
          r[f] = inp.type === 'checkbox' ? inp.checked : inp.value;
          saveRules();
          $('#rulesCount').textContent = state.rules.filter(function (x) { return x.enabled !== false; }).length;
        };
      });
      $('[data-del]', row).onclick = function () { state.rules.splice(+row.dataset.i, 1); saveRules(); renderRules(); };
    });
  }

  function addRule(find, replace, cs) {
    if (!find) return;
    state.rules.push({ id: X.uid('r'), find: find, replace: replace, caseSensitive: !!cs, wholeWord: true, enabled: true });
    saveRules();
    renderRules();
  }

  /* ============================================== APPLY / START OVER */

  function chunked(items, size, fn, onStep, signal) {
    var out = [];
    var i = 0;
    return new Promise(function (resolve, reject) {
      (function next() {
        if (signal && signal.cancelled) return reject(new Error('Stopped'));
        if (i >= items.length) return resolve(out);
        var part = items.slice(i, i + size);
        fn(part).then(function (res) {
          out.push(res);
          i += size;
          if (onStep) onStep(Math.min(i, items.length), items.length);
          setTimeout(next, 0);
        }, reject);
      })();
    });
  }

  function textFields() {
    var c = state.settings.cap;
    return { textParam: c.line1Field || '', text2Param: c.lines === 2 ? (c.line2Field || c.line1Field || '') : '' };
  }

  function apply() {
    var T = state.T;
    if (!T) return toast('Nothing to apply yet.', 'warn');
    var o = captionOpts();
    var range = seqRange(state.settings.updateRange);
    var target = $('#updateTarget').value;
    var byTime = !T.binding || (target !== '' && +target !== T.binding.trackIndex);

    if (byTime) {
      // No link yet: match captions to the MOGRTs already on the chosen track by time.
      if (target === '') return toast('Pick a track to update.', 'warn');
      var items = T.captions.filter(function (c) { return c.e > range[0] && c.s < range[1]; }).map(function (c) {
        var lines = X.captionLines(T, c.id, o);
        return { c: c.id, s: c.s, e: c.e, line1: lines[0], line2: lines[1] || '', text: o.lines === 2 ? lines.join('\r') : lines[0] };
      });
      var job0 = setBusy('Matching captions on V' + (+target + 1));
      return Host.call('updateCaptions', Object.assign({ trackIndex: +target, items: items, matchByTime: true }, textFields())).then(function (res) {
        if (job0.cancelled) return;
        X.bind(T, { trackIndex: +target, styleId: state.library.activeId, aspect: currentAspect(), items: res.linked || [] });
        saveTranscript();
        renderTranscript();
        toast('Updated <b>' + res.updated.length + '</b> MOGRTs on V' + (+target + 1) + ' and linked them.', 'ok');
        status('Linked ' + (res.linked || []).length + ' MOGRTs on V' + (+target + 1) + '.');
      }).catch(fail).then(function () { setBusy(null); });
    }

    var plan = X.applyPlan(T, o).filter(function (p) {
      var it = T.binding.items.filter(function (x) { return x.c === p.c; })[0];
      return p.changed && !(it && it.missing) && p.e > range[0] && p.s < range[1];
    });
    if (!plan.length) { toast('Captions already match the transcript.', 'ok'); return Promise.resolve(); }
    var job = setBusy('Updating ' + plan.length + ' captions in place');
    var updated = 0, missing = [];
    return chunked(plan, 30, function (part) {
      return Host.call('updateCaptions', Object.assign({ trackIndex: T.binding.trackIndex, items: part }, textFields()));
    }, function (i, n) { status('Updating captions… ' + i + ' / ' + n, true); }, job).then(function (results) {
      results.forEach(function (r) { updated += r.updated.length; missing = missing.concat(r.missing); });
      var byNode = {};
      plan.forEach(function (p) { byNode[p.nodeId] = p; });
      T.binding.items.forEach(function (it) {
        if (missing.indexOf(it.nodeId) >= 0) it.missing = true;
        else if (byNode[it.nodeId]) it.text = byNode[it.nodeId].text;
      });
      saveTranscript();
      renderTranscript();
      var msg = 'Updated <b>' + updated + '</b> caption' + (updated === 1 ? '' : 's') + ' in place' + (missing.length ? ' · ' + missing.length + ' deleted in Premiere left alone' : '') + '.';
      toast(msg, 'ok');
      status(msg);
    }).catch(fail).then(function () { setBusy(null); });
  }

  function startOver() {
    var T = state.T;
    if (!T) return toast('Transcribe first.', 'warn');
    var variant = activeVariant();
    if (!variant) { toast('Pick a MOGRT in the Library first.', 'warn'); go('library'); return; }
    var b = T.binding || T.previousBinding;
    var trackIdx = b ? b.trackIndex : null;
    var where = trackIdx != null ? 'V' + (trackIdx + 1) : 'a new track';
    confirmBox('Start over?',
      'This deletes the caption MOGRTs on <b>' + where + '</b> in the processed range, re-cuts captions from the current transcript, and creates a fresh MOGRT layer with <b>' + esc(activeStyle().name) + ' · ' + currentAspect() + '</b>.<br><br>Manual timing and style changes made to those captions in Premiere will be lost.',
      'Start over', 'red').then(function (ok) {
      if (!ok) return;
      X.buildCaptions(T, captionOpts());
      saveTranscript();
      createLayer(trackIdx, true, 'updateRange');
    });
  }

  /* =========================================================== CREATE */

  function createLayer(trackIdx, clearFirst, rangeKey) {
    var T = state.T;
    var variant = activeVariant();
    if (!T) return toast('Transcribe first.', 'warn');
    if (!variant) { toast('Pick a MOGRT in the Library first.', 'warn'); go('library'); return; }
    var o = captionOpts();
    var range = seqRange(state.settings[rangeKey || 'createRange']);
    var caps = T.captions.filter(function (c) { return c.e > range[0] && c.s < range[1]; });
    if (!caps.length) return toast('No captions inside the processed range.', 'warn');
    var items = caps.map(function (c) {
      var lines = X.captionLines(T, c.id, o);
      return { c: c.id, s: c.s, e: c.e, line1: lines[0], line2: lines[1] || '', text: o.lines === 2 ? lines.join('\r') : lines[0] };
    });
    var props = creationProps();
    var job = setBusy((clearFirst ? 'Rebuilding' : 'Creating') + ' ' + items.length + ' caption MOGRTs');
    $('#createBox').classList.remove('hide');
    var p = trackIdx == null || trackIdx === 'new'
      ? Host.call('addVideoTrack', {}).then(function (r) { return r.index; })
      : Promise.resolve(+trackIdx);
    var created = [];
    var target, placeInfo = null;
    return p.then(function (idx) {
      target = idx;
      if (!clearFirst) return null;
      return Host.call('clearTrackRange', { trackIndex: idx, rangeStart: range[0], rangeEnd: range[1], onlyMogrt: true });
    }).then(function () {
      return chunked(items, 20, function (part) {
        return Host.call('insertCaptions', Object.assign({ mogrtPath: variant.path, trackIndex: target, items: part, props: props, fast: state.settings.cap.fastPlace !== false }, textFields()));
      }, function (i, n) {
        $('#createBar').style.width = Math.round(i / n * 100) + '%';
        $('#createMsg').textContent = 'Placing ' + i + ' / ' + n;
        $('#createPct').textContent = Math.round(i / n * 100) + '%';
        status('Placing captions… ' + i + ' / ' + n, true);
      }, job);
    }).then(function (results) {
      var errors = [];
      placeInfo = { copied: 0, imported: 0, fastOff: '' };
      results.forEach(function (r) {
        created = created.concat(r.created); errors = errors.concat(r.errors || []);
        if (r.report) { placeInfo.copied += r.report.copied || 0; placeInfo.imported += r.report.imported || 0; placeInfo.fastOff = placeInfo.fastOff || r.report.fastOff || ''; }
      });
      var keep = T.binding && T.binding.trackIndex === target && !clearFirst ? T.binding.items.filter(function (it) {
        return !created.some(function (c) { return c.c === it.c; });
      }) : [];
      X.bind(T, { trackIndex: target, styleId: state.library.activeId, aspect: currentAspect(), mogrtPath: variant.path, items: keep.concat(created) });
      delete T.previousBinding;
      saveTranscript();
      state.settings.createTarget = String(target);
      saveSettings();
      if (state.settings.cap.captionTrack) return makeCaptionTrack(range).then(function () { return errors; });
      return errors;
    }).then(function (errors) {
      refreshSequence(true);
      renderTranscript();
      var msg = (clearFirst ? 'Rebuilt' : 'Created') + ' <b>' + created.length + '</b> caption MOGRTs on V' + (target + 1) + (errors && errors.length ? ' · ' + errors.length + ' failed' : '') + '.';
      toast(msg, errors && errors.length ? 'warn' : 'ok');
      if (placeInfo && placeInfo.copied) msg += ' Imported the MOGRT ' + placeInfo.imported + '× and copied it ' + placeInfo.copied + '×.';
      if (placeInfo && placeInfo.fastOff) msg += ' Copying was turned off for this MOGRT (' + esc(placeInfo.fastOff) + '), so the rest were imported one by one.';
      status(msg);
    }).catch(fail).then(function () { setBusy(null); $('#createBox').classList.add('hide'); });
  }

  function makeCaptionTrack(range) {
    var srt = X.toSRT(subsetTranscript(range), captionOpts());
    var file = Store.tempFile((state.seq ? state.seq.name : 'captions') + '_eavesdrop.srt');
    if (!Store.writeText(file, srt)) return Promise.resolve();
    return Host.call('importCaptionTrack', { srtPath: file }).catch(function (e) {
      toast('MOGRTs placed, but the caption track failed: ' + esc(e.message), 'warn');
    });
  }

  function subsetTranscript(range) {
    var T = state.T;
    return { captions: T.captions.filter(function (c) { return c.e > range[0] && c.s < range[1]; }), words: T.words, captionOpts: T.captionOpts };
  }

  function exportSRT() {
    if (!state.T) return toast('Nothing to export.', 'warn');
    var srt = X.toSRT(state.T, captionOpts());
    if (!CEP.available) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([srt], { type: 'text/plain' }));
      a.download = (state.seq ? state.seq.name : 'captions') + '.srt';
      a.click();
      return;
    }
    CEP.saveDialog({ title: 'Export SRT', defaultName: (state.seq ? state.seq.name : 'captions') + '.srt', types: ['srt'] }).then(function (p) {
      if (!p) return;
      if (!/\.srt$/i.test(p)) p += '.srt';
      Store.writeText(p, srt);
      toast('Saved ' + esc(Store.basename(p)), 'ok');
    });
  }

  /* ======================================================== CAPTIONS UI */

  function activeStyle() {
    var L = state.library;
    return L.styles.filter(function (s) { return s.id === L.activeId; })[0] || L.styles[0] || null;
  }

  function activeVariant() {
    var st = activeStyle();
    if (!st) return null;
    var a = currentAspect();
    return st.variants[a] || null;
  }

  function creationProps() {
    var c = state.settings.cap;
    if (c.presetId) {
      var p = state.presets.filter(function (x) { return x.id === c.presetId; })[0];
      if (p) return p.props;
    }
    var st = activeStyle();
    return st && st.defaults && st.defaults[currentAspect()] ? st.defaults[currentAspect()] : [];
  }

  function renderCaptions() {
    var c = state.settings.cap;
    var st = activeStyle();
    var a = currentAspect();
    var v = st ? st.variants[a] : null;
    $('#insThumb').innerHTML = v && v.thumb ? '<img src="' + v.thumb + '">' : '<div class="variant" style="position:absolute;inset:0;border:0"><div class="fake"><span>' + esc(st ? st.name.split(' ')[0] : 'NONE') + '</span></div></div>';
    $('#insName').innerHTML = v ? esc(v.file) + '<small>' + esc(st.name) + (st.client ? ' · ' + esc(st.client) : '') + '</small>'
      : st ? esc(st.name) + '<small style="color:var(--amber)">No ' + a + ' version yet. Add one in the Library.</small>' : 'No MOGRT chosen<small>Import one in the Library</small>';
    $$('#aspectSeg button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.v === a);
      b.style.opacity = st && !st.variants[b.dataset.v] ? 0.45 : 1;
    });
    $('#aspectAuto').textContent = c.aspect ? 'MANUAL · sequence is ' + aspectOfSeq() : 'AUTO FROM SEQUENCE';

    // text fields from the MOGRT's params
    var params = (v && v.params ? v.params : []).filter(function (p) { return p.type === 'text'; }).map(function (p) { return p.name; });
    if (!params.length) params = ['Text'];
    var fieldOpts = params.map(function (n) { return '<option>' + esc(n) + '</option>'; }).join('');
    $('#line1Field').innerHTML = '<option value="">First text field (auto)</option>' + fieldOpts;
    $('#line2Field').innerHTML = '<option value="">Same as line 1</option>' + fieldOpts;
    $('#line1Field').value = c.line1Field || '';
    $('#line2Field').value = c.line2Field || '';
    $$('input[name=lines]').forEach(function (r) { r.checked = +r.value === c.lines; });
    $('#line2Wrap').classList.toggle('hide', c.lines !== 2);
    var dbl = $('input[name=lines][value="2"]').closest('.opt');
    dbl.classList.toggle('disabled', false);

    // presets
    $('#presetSelect').innerHTML = '<option value="">Style default' + (st && st.defaults && st.defaults[a] ? ' (saved)' : ' (as designed)') + '</option>' +
      state.presets.map(function (p) { return '<option value="' + p.id + '">' + esc((p.client ? p.client + ' · ' : '') + p.name) + '</option>'; }).join('');
    $('#presetSelect').value = c.presetId || '';

    var tab = c.charTab || charTabFor(a);
    $$('#charSeg button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === tab); });
    $('#charRange').value = c.chars[tab];
    $('#charVal').textContent = c.chars[tab];
    $('#optSingleWord').checked = c.singleWord;
    $('#optCaptionTrack').checked = c.captionTrack;
    $('#optFastPlace').checked = c.fastPlace !== false;
    $('#pauseRange').value = c.pauseSplit;
    $('#pauseVal').textContent = (+c.pauseSplit).toFixed(2) + ' s';
    $('#maxDurRange').value = c.maxDuration;
    $('#maxDurVal').textContent = c.maxDuration ? c.maxDuration + ' s' : 'off';
    $('#optRemoveGaps').checked = c.removeGaps;
    $('#optRemovePunct').checked = c.removePunctuation;
    $('#optRemoveBreaks').checked = c.removeLineBreaks;
    $('#caseSelect').value = c.caseMode;
    $$('input[name=createRange]').forEach(function (r) { r.checked = r.value === state.settings.createRange; });
    $$('input[name=updateRange]').forEach(function (r) { r.checked = r.value === state.settings.updateRange; });
    $$('#view-captions input[type=range]').forEach(rangeFill);
    renderTrackSelects();
    renderHero();
  }

  /** Caption-shape settings changed: re-time without re-cutting (cutting only happens on Start Over). */
  function capChanged(recut) {
    saveSettings();
    if (state.T && recut && !state.T.binding) {
      X.buildCaptions(state.T, captionOpts());
      saveTranscript();
    } else if (state.T) {
      state.T.captionOpts = captionOpts();
      X.timeCaptions(state.T, captionOpts());
    }
    updateDock();
  }

  /* ========================================================== LIBRARY */

  // "16x9", "16-9", "16 9", "16:9", "16_9", "16.9", "16•9", "16×9" ... any single non-letter separator (or x).
  var SEP = '(?:\\s*(?:[xX]|[^A-Za-z0-9\\s])\\s*|\\s+)';
  var ASPECT_NUM = [
    ['16x9', new RegExp('(^|[^0-9])16' + SEP + '9(?![0-9])', 'g')],
    ['9x16', new RegExp('(^|[^0-9])9' + SEP + '16(?![0-9])', 'g')],
    ['1x1', new RegExp('(^|[^0-9])1' + SEP + '1(?![0-9])', 'g')]
  ];
  var ASPECT_WORDS = [
    ['16x9', /\b(landscape|horizontal|widescreen|wide)\b/ig],
    ['9x16', /\b(portrait|vertical)\b/ig],
    ['1x1', /\b(square)\b/ig]
  ];

  /** Aspect named in a file or folder name ("16•9 Akira", "Portrait"), or null. Numbers beat words. */
  function aspectOf(text) {
    text = String(text || '').replace(/\.mogrt$/i, '');
    var lists = [ASPECT_NUM, ASPECT_WORDS];
    for (var l = 0; l < lists.length; l++) {
      for (var i = 0; i < lists[l].length; i++) {
        var rx = lists[l][i][1]; rx.lastIndex = 0;
        if (rx.test(text)) { rx.lastIndex = 0; return lists[l][i][0]; }
      }
    }
    return null;
  }

  function guessAspect(name, w, h) {
    var a = aspectOf(name);
    if (a) return a;
    if (w && h) { var r = w / h; return r > 1.2 ? '16x9' : r < 0.83 ? '9x16' : '1x1'; }
    return '16x9';
  }

  /** Style name with the aspect taken out: "16•9 Akira Subtitles.mogrt" -> "Akira Subtitles". May be ''. */
  function cleanStyleName(name) {
    var s = String(name || '').replace(/\.mogrt$/i, '');
    ASPECT_NUM.forEach(function (pair) { pair[1].lastIndex = 0; s = s.replace(pair[1], '$1 '); });
    ASPECT_WORDS.forEach(function (pair) { pair[1].lastIndex = 0; s = s.replace(pair[1], ' '); });
    return s.replace(/^[\s_\-.()\[\]]+|[\s_\-.()\[\]]+$/g, '').replace(/[_\s]+/g, ' ').replace(/\(\s*\)|\[\s*\]/g, '').trim();
  }

  function importMogrt(intoStyleId, forceAspect) {
    var pick = CEP.available
      ? CEP.openDialog({ multiple: !intoStyleId, title: 'Import MOGRT', types: ['mogrt'] })
      : Promise.resolve(['C:/Users/Arukami/Documents/MOGRTs/9-16 Bold Pop.mogrt']);
    return pick.then(function (paths) {
      if (!paths || !paths.length) return;
      setBusy('Importing ' + paths.length + ' MOGRT' + (paths.length > 1 ? 's' : ''));
      return importPaths(paths.map(function (p) { return { path: p }; }), intoStyleId, forceAspect).then(function () {
        toast('Imported ' + paths.length + ' MOGRT' + (paths.length > 1 ? 's' : '') + ' into your library.', 'ok');
      });
    }).catch(fail).then(function () { setBusy(null); });
  }

  /**
   * Copy MOGRTs into the library. items: [{path, folder?}]. A file in a subfolder of the
   * drop folder joins the style named after that subfolder; otherwise the style name comes
   * from the MOGRT (or file) name with the aspect words stripped, so "9-16 Bold Pop" and
   * "16x9 Bold Pop" become two versions of "Bold Pop".
   */
  function importPaths(items, intoStyleId, forceAspect, opts) {
    opts = opts || {};
    var lastId = null, done = 0, inspect = false;
    // Start the engine once (it reads names, text fields and thumbnails); without it, import by file name.
    var p = Backend.ensure().then(function () { inspect = true; }, function () { inspect = false; });
    items.forEach(function (item) {
      var src = item.path;
      p = p.then(function () {
        if (opts.progress) opts.progress(++done, items.length);
        return inspect ? Backend.post('/mogrt/inspect', { path: src }).catch(function () { return null; }) : null;
      }).then(function (info) {
        var file = Store.basename(src);
        var folders = (item.folders || (item.folder ? [item.folder] : [])).slice().reverse(); // nearest first
        // Aspect: forced slot > file name > folder names (Landscape / Portrait / Square) > MOGRT size.
        var aspect = forceAspect || aspectOf(file);
        for (var i = 0; !aspect && i < folders.length; i++) aspect = aspectOf(folders[i]);
        if (!aspect) aspect = (info && info.aspect) || guessAspect(file, info && info.width, info && info.height);
        // Style name: file name without the aspect > nearest folder that isn't just an aspect > MOGRT's own name.
        var name = cleanStyleName(file);
        for (var j = 0; !name && j < folders.length; j++) name = cleanStyleName(folders[j]);
        if (!name && info && info.name) name = cleanStyleName(info.name);
        if (!name) name = file.replace(/\.mogrt$/i, '');
        var style = intoStyleId ? state.library.styles.filter(function (s) { return s.id === intoStyleId; })[0]
          : state.library.styles.filter(function (s) { return s.name.toLowerCase() === name.toLowerCase(); })[0];
        if (!style) {
          style = { id: X.uid('st'), name: name, client: '', variants: {}, defaults: {} };
          state.library.styles.push(style);
        }
        // Files from the MOGRT folder are used where they are; picked files are copied into the library.
        var dest = opts.inPlace ? src : Store.importFile(src, style.id);
        var thumb = info && info.thumbnail ? Store.saveDataUrl(info.thumbnail, 'thumbs/' + style.id + '-' + aspect) : null;
        style.variants[aspect] = {
          file: file,
          path: dest,
          source: src,
          params: info && info.params ? info.params : [{ name: 'Text', type: 'text' }],
          thumb: thumb,
          width: info && info.width, height: info && info.height,
          imported: new Date().toISOString()
        };
        lastId = style.id;
      });
    });
    return p.then(function () {
      if (!state.library.activeId && lastId) state.library.activeId = lastId;
      saveLibrary();
      renderLibrary();
      return items.length;
    });
  }

  /* ---------------------------------------------- MOGRT drop folder */

  function dropFolder() {
    return state.settings.dropFolder ? Store.ensureDir(state.settings.dropFolder) : Store.defaultDropDir();
  }

  var dropScanning = null, dropAgain = false, stopWatch = function () {};

  /**
   * Import every .mogrt in the drop folder that is new or changed since the last scan.
   * Files deleted from the folder stay in the library (remove them there).
   */
  function scanDropFolder(manual) {
    if (!Store.persistent) {
      if (manual) toast('The MOGRT folder works inside Premiere. In this preview, use + Import MOGRT.', 'warn');
      return Promise.resolve(0);
    }
    if (dropScanning) { dropAgain = true; return dropScanning; }
    var dir = dropFolder();
    var seen = state.library.seen || (state.library.seen = {});
    // Rescan also brings back folder MOGRTs that were removed from the library; the automatic scan only adds new or changed files.
    var inLib = {};
    if (manual) state.library.styles.forEach(function (st) {
      Object.keys(st.variants || {}).forEach(function (k) { var v = st.variants[k]; if (v && v.source) inLib[String(v.source).toLowerCase()] = 1; });
    });
    var todo = Store.listMogrts(dir, state.settings.dropSubfolders !== false).filter(function (f) {
      var key = f.path.toLowerCase();
      return seen[key] !== f.size + ':' + f.mtime || (manual && !inLib[key]);
    });
    if (!todo.length) {
      if (manual) toast('No new MOGRTs in your folder.', 'ok');
      renderDropInfo();
      return Promise.resolve(0);
    }
    dropScanning = importPaths(todo, null, null, {
      inPlace: true,
      progress: function (i, n) { status('Adding MOGRTs from your folder: ' + i + ' of ' + n + '…', true); }
    }).then(function (n) {
      status('Added ' + n + ' MOGRT' + (n > 1 ? 's' : '') + ' from your MOGRT folder.');
      todo.forEach(function (f) { seen[f.path.toLowerCase()] = f.size + ':' + f.mtime; });
      saveLibrary();
      toast('Added ' + n + ' MOGRT' + (n > 1 ? 's' : '') + ' from your MOGRT folder.', 'ok');
      return n;
    }).catch(fail).then(function (n) {
      dropScanning = null;
      renderDropInfo();
      if (dropAgain) { dropAgain = false; return scanDropFolder(false); }
      return n;
    });
    return dropScanning;
  }

  var scanSoon = debounce(function () { scanDropFolder(false); }, 1500);

  function watchDropFolder() {
    stopWatch();
    if (!Store.persistent) return;
    stopWatch = Store.watch(dropFolder(), scanSoon);
  }

  function renderDropInfo() {
    var el = $('#dropPath');
    if (!el) return;
    el.textContent = Store.persistent ? dropFolder() : 'Documents\\Eavesdrop MOGRTs';
    el.title = el.textContent;
    var sub = $('#dropSubfolders');
    if (sub) sub.checked = state.settings.dropSubfolders !== false;
  }

  function chooseDropFolder() {
    if (!CEP.available) return toast('Choosing a folder works inside Premiere.', 'warn');
    CEP.openDialog({ folder: true, title: 'Choose your MOGRT folder', initialPath: dropFolder() }).then(function (paths) {
      if (!paths || !paths.length) return;
      state.settings.dropFolder = paths[0];
      saveSettings();
      renderDropInfo();
      watchDropFolder();
      return scanDropFolder(true);
    });
  }

  function renderLibrary() {
    renderDropInfo();
    var L = state.library;
    $('#libCount').textContent = L.styles.length + ' STYLES';
    var grid = $('#libGrid');
    var a = currentAspect();
    if (!L.styles.length) {
      grid.innerHTML = '<div class="card" style="grid-column:1/-1"><div class="tx-empty">Your library is empty. Import a .mogrt to start. Name files like “9-16 My Style.mogrt” and Eavesdrop sorts the versions for you.</div></div>';
      renderHero();
      return;
    }
    grid.innerHTML = '';
    L.styles.forEach(function (st, i) {
      var active = st.id === L.activeId;
      var card = document.createElement('div');
      card.className = 'card style-card' + (active ? ' hot' : '');
      card.innerHTML =
        '<div class="hd"><span class="no">No.' + (i < 9 ? '0' : '') + (i + 1) + '</span>' +
        '<span class="btn-row">' + (active ? '<span class="chip red">In use</span>' : '<button class="btn small red" data-use>Use</button>') + '</span></div>' +
        '<div class="body">' +
        '<div class="fam">' + esc(st.client || 'No client') + '</div>' +
        '<div class="ttl">' + esc(st.name) + '</div>' +
        '<div class="variants">' + ['16x9', '1x1', '9x16'].map(function (ar) {
          var v = st.variants[ar];
          return '<div class="variant ' + (v ? 'has' : '') + (active && ar === a ? ' cur' : '') + '" data-aspect="' + ar + '" title="' + (v ? esc(v.file) : 'Add a ' + ar + ' version') + '">' +
            (v ? (v.thumb ? '<img src="' + v.thumb + '">' : '<div class="fake"><span>' + esc(st.name.split(' ')[0]) + '</span></div>') + '<span class="ar">' + ar + '</span>' : '+ ' + ar) + '</div>';
        }).join('') + '</div>' +
        '<div class="meta">' + Object.keys(st.variants).map(function (ar) { return '<span class="chip">' + ar + '</span>'; }).join('') +
        (st.defaults && Object.keys(st.defaults).length ? '<span class="chip green">Default saved</span>' : '') + '</div>' +
        '<div class="btn-row mt14"><button class="btn small ghost" data-rename>Rename</button><button class="btn small ghost" data-client>Client</button><span class="sp"></span><button class="btn small ghost" data-del>Delete</button></div>' +
        '</div>';
      var use = $('[data-use]', card);
      if (use) use.onclick = function () { L.activeId = st.id; saveLibrary(); renderLibrary(); toast('Captions will use <b>' + esc(st.name) + '</b>.', 'ok'); };
      $$('.variant', card).forEach(function (el) {
        el.onclick = function () {
          var ar = el.dataset.aspect;
          if (st.variants[ar]) {
            L.activeId = st.id;
            state.settings.cap.aspect = ar === aspectOfSeq() ? null : ar;
            saveLibrary(); saveSettings(); renderLibrary();
          } else {
            importMogrt(st.id, ar);
          }
        };
        el.oncontextmenu = function (ev) {
          ev.preventDefault();
          var ar = el.dataset.aspect;
          if (!st.variants[ar]) return;
          confirmBox('Remove ' + ar + ' version?', 'Removes <b>' + esc(st.variants[ar].file) + '</b> from this style. Captions already on the timeline are not touched.', 'Remove').then(function (ok) {
            if (ok) { delete st.variants[ar]; saveLibrary(); renderLibrary(); }
          });
        };
      });
      $('[data-rename]', card).onclick = function () {
        promptBox('Rename style', [{ key: 'name', label: 'Style name', value: st.name }]).then(function (r) {
          if (r && r.name) { st.name = r.name; saveLibrary(); renderLibrary(); }
        });
      };
      $('[data-client]', card).onclick = function () {
        promptBox('Client', [{ key: 'client', label: 'Client', value: st.client, options: clients() }]).then(function (r) {
          if (r) { st.client = r.client; saveLibrary(); renderLibrary(); }
        });
      };
      $('[data-del]', card).onclick = function () {
        confirmBox('Delete style?', 'Removes <b>' + esc(st.name) + '</b> and its MOGRT copies from your library. Captions already on the timeline stay.', 'Delete').then(function (ok) {
          if (!ok) return;
          L.styles = L.styles.filter(function (x) { return x !== st; });
          if (L.activeId === st.id) L.activeId = L.styles[0] ? L.styles[0].id : null;
          Store.removeDir(Store.path('library', Store.safeName(st.id)));
          saveLibrary(); renderLibrary();
        });
      };
      grid.appendChild(card);
    });
    renderHero();
  }

  function clients() {
    var set = {};
    state.presets.forEach(function (p) { if (p.client) set[p.client] = 1; });
    state.library.styles.forEach(function (s) { if (s.client) set[s.client] = 1; });
    return Object.keys(set).sort();
  }

  /* ============================================================ STYLE */

  function readSelected() {
    setBusy('Reading selected MOGRT');
    return Host.call('readSelectedMogrt', {}).then(function (sel) {
      state.sel = sel;
      state.sel.include = {};
      sel.props.forEach(function (p) { state.sel.include[p.name] = p.type !== 'group'; });
      renderStyle();
      renderTrackSelects();
      status('Read <b>' + esc(sel.name) + '</b> on V' + (sel.trackIndex + 1) + ' · ' + sel.props.filter(function (p) { return p.type !== 'group'; }).length + ' properties.');
    }).catch(fail).then(function () { setBusy(null); });
  }

  function argbToHex(v) {
    var r = v[1], g = v[2], b = v[3];
    return '#' + [r, g, b].map(function (x) { x = Math.max(0, Math.min(255, Math.round(x))).toString(16); return x.length < 2 ? '0' + x : x; }).join('');
  }
  function hexToArgb(hex, alpha) {
    var n = parseInt(hex.slice(1), 16);
    return [alpha == null ? 255 : alpha, (n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function fontInfo(v) {
    if (!v || typeof v !== 'object') return '';
    var f = v.fontEditValue ? [].concat(v.fontEditValue)[0] : '';
    var sz = v.fontSizeEditValue ? [].concat(v.fontSizeEditValue)[0] : '';
    return [f, sz ? sz + ' pt' : ''].filter(Boolean).join(' · ');
  }

  function renderStyle() {
    var sel = state.sel;
    var list = $('#propList');
    $('#selInfo').textContent = sel ? sel.name.toUpperCase() + ' · V' + (sel.trackIndex + 1) : 'NOTHING READ';
    if (!sel) {
      list.innerHTML = '<div class="tx-empty">Select a caption MOGRT on the timeline and press Read selected</div>';
    } else {
      list.innerHTML = '';
      sel.props.forEach(function (p) {
        var row = document.createElement('div');
        if (p.type === 'group') {
          row.className = 'prop group';
          row.innerHTML = '<span class="pn">' + esc(p.name) + '</span>';
          list.appendChild(row);
          return;
        }
        row.className = 'prop';
        var inc = sel.include[p.name] !== false;
        var ctl = '';
        if (p.type === 'color') ctl = '<input type="color" class="swatch" value="' + argbToHex(p.value) + '"><span class="mono muted" style="font-size:11px">' + argbToHex(p.value).toUpperCase() + '</span>';
        else if (p.type === 'checkbox') ctl = '<label class="opt"><input type="checkbox" ' + (p.value ? 'checked' : '') + '><span class="box"></span><span>' + (p.value ? 'On' : 'Off') + '</span></label>';
        else if (p.type === 'number' || p.type === 'dropdown') {
          var hasRange = p.min != null && p.max != null;
          ctl = (hasRange ? '<input type="range" min="' + p.min + '" max="' + p.max + '" step="' + (p.max - p.min > 20 ? 1 : 0.1) + '" value="' + p.value + '">' : '') +
            '<input class="num" value="' + p.value + '">';
        } else if (p.type === 'vector') ctl = '<input class="num" data-k="0" value="' + p.value[0] + '"><span class="muted">X</span><input class="num" data-k="1" value="' + p.value[1] + '"><span class="muted">Y</span>';
        else if (p.type === 'text') ctl = '<span class="font">' + esc(fontInfo(p.value) || 'Font & style') + '</span><span class="chip">Text kept per caption</span>';
        else ctl = '<span class="font">' + esc(JSON.stringify(p.value)).slice(0, 80) + '</span>';
        row.innerHTML = '<label class="opt" title="Include in Sync All / presets"><input type="checkbox" data-inc ' + (inc ? 'checked' : '') + '><span class="box"></span></label>' +
          '<span class="pn">' + esc(p.name) + '<small>' + p.type + '</small></span><span class="pv">' + ctl + '</span>';
        $('[data-inc]', row).onchange = function (e) { sel.include[p.name] = e.target.checked; };
        var sw = $('input[type=color]', row);
        if (sw) sw.oninput = function () { p.value = hexToArgb(sw.value, p.value[0]); $('.mono', row).textContent = sw.value.toUpperCase(); p.touched = true; };
        var cb = $('.pv input[type=checkbox]', row);
        if (cb) cb.onchange = function () { p.value = cb.checked; $('.pv span:last-child', row).textContent = cb.checked ? 'On' : 'Off'; p.touched = true; };
        var rg = $('input[type=range]', row), num = $$('input.num', row);
        if (rg) { rangeFill(rg); rg.oninput = function () { p.value = +rg.value; num[0].value = rg.value; rangeFill(rg); p.touched = true; }; }
        num.forEach(function (n) {
          n.onchange = function () {
            var v = parseFloat(n.value);
            if (isNaN(v)) return;
            if (p.type === 'vector') p.value[+n.dataset.k] = v; else { p.value = v; if (rg) { rg.value = v; rangeFill(rg); } }
            p.touched = true;
          };
        });
        list.appendChild(row);
      });
    }
    renderPresets();
    renderHero();
  }

  function chosenProps() {
    if (!state.sel) return null;
    return state.sel.props.filter(function (p) { return p.type !== 'group' && state.sel.include[p.name] !== false; })
      .map(function (p) { return { name: p.name, type: p.type, value: p.value }; });
  }

  function needSel() {
    if (!state.sel) { toast('Select a caption MOGRT in Premiere and press <b>Read selected</b> first.', 'warn'); return false; }
    return true;
  }

  function pushSelected() {
    if (!needSel()) return;
    setBusy('Pushing properties');
    Host.call('applyProps', { target: 'selected', props: chosenProps() }).then(function (r) {
      toast('Updated ' + r.applied + ' selected MOGRT' + (r.applied === 1 ? '' : 's') + '.', 'ok');
    }).catch(fail).then(function () { setBusy(null); });
  }

  function syncAll(props, trackIndex, label) {
    props = props || chosenProps();
    if (!props) return needSel();
    var idx = trackIndex != null ? trackIndex : +$('#syncTrack').value;
    setBusy('Syncing every MOGRT on V' + (idx + 1));
    return Host.call('applyProps', { target: 'track', trackIndex: idx, props: props, skipNodeId: state.sel ? state.sel.nodeId : null }).then(function (r) {
      var msg = (label ? esc(label) + ': ' : '') + 'Synced <b>' + r.applied + '</b> MOGRTs on V' + (idx + 1) + (r.failed ? ' · ' + r.failed + ' could not be changed' : '') + '. Text was left as is.';
      toast(msg, r.failed ? 'warn' : 'ok');
      status(msg);
    }).catch(fail).then(function () { setBusy(null); });
  }

  function makeDefault(props) {
    props = props || chosenProps();
    if (!props) return needSel();
    var st = activeStyle();
    if (!st) return toast('Import a MOGRT into the Library first.', 'warn');
    var a = currentAspect();
    st.defaults = st.defaults || {};
    st.defaults[a] = props;
    state.settings.cap.presetId = '';
    saveLibrary(); saveSettings();
    toast('New <b>' + esc(st.name) + ' · ' + a + '</b> captions will be created with these settings.', 'ok');
    renderLibrary(); renderStyle();
  }

  function savePreset() {
    var props = chosenProps();
    if (!props) return needSel();
    var st = activeStyle();
    promptBox('Save preset', [
      { key: 'client', label: 'Client', options: clients(), placeholder: 'The Oaks', value: st && st.client || '' },
      { key: 'name', label: 'Preset name', placeholder: 'Bold yellow · bounce', value: '' }
    ], 'Save preset').then(function (r) {
      if (!r || !r.name) return;
      state.presets.push({ id: X.uid('p'), client: r.client, name: r.name, styleId: st ? st.id : null, aspect: currentAspect(), props: props, created: new Date().toISOString().slice(0, 10) });
      savePresets();
      renderPresets();
      toast('Saved preset <b>' + esc(r.name) + '</b>' + (r.client ? ' for ' + esc(r.client) : '') + '.', 'ok');
    });
  }

  function renderPresets() {
    var box = $('#clientList');
    $('#presetCount').textContent = state.presets.length + ' PRESETS';
    if (!state.presets.length) { box.innerHTML = '<div class="tx-empty">No presets yet. Read a styled caption and press Save preset.</div>'; return; }
    var groups = {};
    state.presets.forEach(function (p) { (groups[p.client || 'No client'] = groups[p.client || 'No client'] || []).push(p); });
    box.innerHTML = '';
    Object.keys(groups).sort().forEach(function (cn, gi) {
      var g = document.createElement('div');
      g.className = 'client';
      g.innerHTML = '<div class="client-h"><span class="n">' + (gi < 9 ? '0' : '') + (gi + 1) + '</span><span class="cn">' + esc(cn) + '</span><span class="chip">' + groups[cn].length + '</span><span class="sq"></span></div>';
      groups[cn].forEach(function (p) {
        var st = state.library.styles.filter(function (s) { return s.id === p.styleId; })[0];
        var row = document.createElement('div');
        row.className = 'preset';
        var inUse = state.settings.cap.presetId === p.id;
        row.innerHTML = '<span class="dot ' + (inUse ? 'on' : '') + '"></span><span class="pn2">' + esc(p.name) + '<small>' + esc(st ? st.name : 'any style') + ' · ' + (p.aspect || '') + ' · ' + p.props.length + ' props</small></span>' +
          '<span class="acts"><button class="btn small ghost" data-a="sel">Selected</button><button class="btn small ghost" data-a="sync">Sync track</button>' +
          '<button class="btn small ' + (inUse ? 'red' : 'ghost') + '" data-a="use">' + (inUse ? 'In use' : 'Use for new') + '</button><button class="btn small ghost" data-a="del">✕</button></span>';
        $('[data-a=sel]', row).onclick = function () {
          setBusy('Applying preset');
          Host.call('applyProps', { target: 'selected', props: p.props }).then(function (r) { toast(esc(p.name) + ' → ' + r.applied + ' selected', 'ok'); }).catch(fail).then(function () { setBusy(null); });
        };
        $('[data-a=sync]', row).onclick = function () { syncAll(p.props, +$('#syncTrack').value, p.name); };
        $('[data-a=use]', row).onclick = function () {
          state.settings.cap.presetId = inUse ? '' : p.id;
          if (!inUse && p.styleId && state.library.styles.some(function (s) { return s.id === p.styleId; })) { state.library.activeId = p.styleId; saveLibrary(); }
          saveSettings(); renderPresets();
          toast(inUse ? 'New captions use the style default again.' : 'New captions will use <b>' + esc(p.name) + '</b>.', 'ok');
        };
        $('[data-a=del]', row).onclick = function () {
          confirmBox('Delete preset?', 'Delete <b>' + esc(p.name) + '</b>' + (p.client ? ' (' + esc(p.client) + ')' : '') + '?', 'Delete').then(function (ok) {
            if (!ok) return;
            state.presets = state.presets.filter(function (x) { return x !== p; });
            if (state.settings.cap.presetId === p.id) state.settings.cap.presetId = '';
            savePresets(); saveSettings(); renderPresets();
          });
        };
        g.appendChild(row);
      });
      box.appendChild(g);
    });
  }

  /* =========================================================== MODELS */

  function refreshModels() {
    return Backend.get('/models').then(function (r) {
      state.models = r.models;
      renderModels();
      renderModelSelect();
      var active = state.models.filter(function (m) { return m.downloading; });
      if (active.length && state.settings.view === 'models') setTimeout(refreshModels, 700);
    }).catch(function () {
      renderModels();
    });
  }

  function renderModels() {
    var grid = $('#modelGrid');
    var ms = state.models;
    $('#modelCount').textContent = ms.filter(function (m) { return m.installed; }).length + ' INSTALLED';
    if (!ms.length) {
      grid.innerHTML = '<div class="card" style="grid-column:1/-1"><div class="tx-empty">' + (state.backend.online ? 'Loading models…' : 'Engine offline. Press Restart engine, or run the installer once.') + '</div></div>';
      return;
    }
    grid.innerHTML = '';
    ms.forEach(function (m, i) {
      var inUse = state.settings.model === m.id;
      var card = document.createElement('div');
      card.className = 'card model-card' + (inUse ? ' hot' : '') + (m.installed ? ' installed' : '');
      var stateChip = m.downloading ? '<span class="chip mixed">Downloading</span>' : m.installed ? (inUse ? '<span class="chip red">In use</span>' : '<span class="chip green">Installed</span>') : '<span class="chip">Not installed</span>';
      card.innerHTML =
        '<div class="row"><span class="no">No.' + (i < 9 ? '0' : '') + (i + 1) + '</span>' + stateChip + '</div>' +
        '<div class="fam" style="margin-top:8px">' + esc(m.vendor) + ' · ' + esc(m.family) + '</div>' +
        '<div class="ttl">' + esc(m.name) + '</div>' +
        (m.badge ? '<div class="sub" style="color:var(--text)">' + esc(m.badge) + '</div>' : '') +
        '<div class="langs">' + m.languages.map(function (l) { return '<span class="chip ' + (l === 'ar' || l === 'en' ? 'white' : '') + '">' + esc(l) + '</span>'; }).join('') + '</div>' +
        '<div class="desc">' + esc(m.description) + '</div>' +
        (m.downloading ? '<div class="progress mt8"><i style="width:' + Math.round((m.progress || 0) * 100) + '%"></i></div><div class="progress-label"><span>' + esc(m.message || 'Downloading') + '</span><span>' + Math.round((m.progress || 0) * 100) + '%</span></div>' : '') +
        '<div class="foot">' +
        (m.installed ? (inUse ? '' : '<button class="btn small red" data-a="use">Use</button>') + '<button class="btn small ghost" data-a="del">Delete</button>'
          : m.downloading ? '<button class="btn small ghost" data-a="cancel">Cancel</button>' : '<button class="btn small red" data-a="dl">Download</button>') +
        '<span class="size">' + (m.sizeMB ? (m.sizeMB >= 1000 ? (m.sizeMB / 1024).toFixed(1) + ' GB' : m.sizeMB + ' MB') : '') + '</span></div>' +
        '<svg class="barcode bc" data-code="' + esc(m.id) + '" preserveAspectRatio="none"></svg>';
      barcode($('.bc', card));
      var act = function (a, fn) { var b = $('[data-a=' + a + ']', card); if (b) b.onclick = fn; };
      act('use', function () { state.settings.model = m.id; saveSettings(); renderModels(); renderModelSelect(); toast('Using <b>' + esc(m.name) + '</b>.', 'ok'); });
      act('dl', function () {
        Backend.post('/models/download', { id: m.id }).then(function () { toast('Downloading <b>' + esc(m.name) + '</b>…'); refreshModels(); }).catch(fail);
      });
      act('cancel', function () { if (m.jobId) Backend.post('/jobs/' + m.jobId + '/cancel').then(refreshModels); });
      act('del', function () {
        confirmBox('Delete model?', 'Delete <b>' + esc(m.name) + '</b> from disk? You can download it again later.', 'Delete').then(function (ok) {
          if (ok) Backend.post('/models/delete', { id: m.id }).then(refreshModels).catch(fail);
        });
      });
      grid.appendChild(card);
    });
    renderHero();
  }

  function renderModelSelect() {
    var sel = $('#modelSelect');
    var ms = state.models.length ? state.models : [{ id: state.settings.model, name: state.settings.model, installed: true, languages: [] }];
    sel.innerHTML = ms.map(function (m) {
      return '<option value="' + esc(m.id) + '">' + esc(m.name) + (m.installed ? '' : ' (not downloaded)') + '</option>';
    }).join('');
    sel.value = state.settings.model;
    var m = ms.filter(function (x) { return x.id === state.settings.model; })[0];
    $('#modelHint').textContent = m && m.badge ? m.badge + (m.installed ? '' : ' · download it in Models') : '';
    $('#stModel').textContent = m ? m.name.replace(/ TDT| \(.*\)/g, '') : '—';
    $('#engModel').textContent = m ? m.name : 'no model';
    var lang = state.settings.language;
    var warn = '';
    if (m && m.family === 'parakeet' && lang === 'ar') warn = 'Parakeet has no Arabic. Use Whisper Large v3 for Arabic.';
    else if (m && m.languages && m.languages.length === 1 && m.languages[0] === 'en' && lang !== 'en' && lang !== 'auto') warn = 'This model only understands English.';
    $('#langHint').innerHTML = warn ? '<span style="color:var(--amber)">' + warn + '</span>' : '';
  }

  /* ========================================================= ADVANCED */

  var VAD_SLIDERS = [
    { key: 'threshold', name: 'Silence Sensitivity', min: 0.3, max: 0.9, step: 0.01, fmt: function (v) { return (+v).toFixed(2); }, tip: 'How sure the detector must be that someone is talking. Raise it to ignore breaths and room tone; lower it for quiet or distant voices.' },
    { key: 'minSpeechMs', name: 'Ignore Tiny Blips', min: 100, max: 600, step: 10, unit: 'ms', tip: 'Sounds shorter than this are not treated as speech (clicks, lip smacks, short noises).' },
    { key: 'minSilenceMs', name: 'Minimum Pause to Split', min: 100, max: 800, step: 10, unit: 'ms', tip: 'Silence must last at least this long before the detector closes a speech region.' },
    { key: 'maxDuration', cap: true, name: 'Max Line Length (time)', min: 0, max: 12, step: 0.5, unit: 's', ends: ['off', '12 s'], tip: 'Longest a single caption may stay on screen. 0 means no limit.' },
    { key: 'padMs', name: 'Edge Cushion', min: 0, max: 150, step: 5, unit: 'ms', tip: 'Extra audio kept before and after each speech region so the first and last syllables are not clipped.' },
    { key: 'overlapS', name: 'Segment Overlap', min: 0, max: 0.3, step: 0.01, unit: 's', fmt: function (v) { return (+v).toFixed(2); }, tip: 'Audio shared between neighbouring chunks so a word that falls on a cut is not lost.' }
  ];

  function openAdvanced() {
    var body = document.importNode($('#tpl-advanced').content, true);
    var wrap = document.createElement('div');
    wrap.appendChild(body);
    var v = state.settings.vad;
    $('#vadMode', wrap).value = v.mode;
    $('#vadMode', wrap).onchange = function (e) { v.mode = e.target.value; saveSettings(); };
    var host = $('#vadSliders', wrap);
    VAD_SLIDERS.forEach(function (s) {
      var obj = s.cap ? state.settings.cap : v;
      var val = obj[s.key];
      var fmt = function (x) { return (s.fmt ? s.fmt(x) : x) + (s.unit ? ' ' + s.unit : ''); };
      var d = document.createElement('div');
      d.className = 'slider';
      d.innerHTML = '<div class="top"><span class="name">' + s.name + ' <span class="q" data-tip="' + esc(s.tip) + '">?</span></span><span class="val">' + fmt(val) + '</span></div>' +
        '<input type="range" min="' + s.min + '" max="' + s.max + '" step="' + s.step + '" value="' + val + '">' +
        '<div class="ends"><span>' + (s.ends ? s.ends[0] : fmt(s.min)) + '</span><span>' + (s.ends ? s.ends[1] : fmt(s.max)) + '</span></div>';
      var r = $('input', d);
      rangeFill(r);
      r.oninput = function () { obj[s.key] = +r.value; $('.val', d).textContent = fmt(r.value); rangeFill(r); saveSettings(); };
      host.appendChild(d);
    });
    var foot = document.createElement('div');
    foot.className = 'inline';
    foot.innerHTML = '<div class="seg" id="advDevice"><button data-v="auto">Auto</button><button data-v="gpu">GPU</button><button data-v="cpu">CPU</button></div><span class="gpu-name mono" style="font-size:11.5px;color:var(--green)">' + esc(gpuLabel()) + '</span>';
    segBind($('#advDevice', foot), state.settings.device, function (val) { state.settings.device = val; saveSettings(); renderDevice(); });
    modal('Auto Captions', wrap, [{ label: 'Close', cls: '' }], { footLeft: foot });
  }

  function gpuLabel() {
    var g = state.backend.gpu;
    return g && g.name ? g.name : state.backend.online ? 'No NVIDIA GPU found' : 'Engine offline';
  }

  function segBind(seg, value, onChange) {
    $$('button', seg).forEach(function (b) {
      b.classList.toggle('on', b.dataset.v === value);
      b.onclick = function () {
        $$('button', seg).forEach(function (x) { x.classList.toggle('on', x === b); });
        onChange(b.dataset.v);
      };
    });
  }

  function renderDevice() {
    var g = state.backend.gpu;
    var dev = state.settings.device;
    segBind($('#deviceSeg'), dev, function (v) { state.settings.device = v; saveSettings(); renderDevice(); });
    $('#gpuName').textContent = gpuLabel();
    $('#gpuName').classList.toggle('none', !(g && g.name));
    var useGpu = dev !== 'cpu' && g && g.cuda;
    $('#stDevice').textContent = useGpu ? (g.name || 'GPU').replace(/NVIDIA GeForce /, '') : 'CPU';
    $('#engDevice').textContent = useGpu ? g.name : 'CPU';
        $('#sbGpu').textContent = useGpu ? 'GPU' : 'CPU';
    $('#miniGpuTxt').textContent = !state.backend.online ? 'Engine off' : useGpu ? (g.name || 'GPU').replace(/NVIDIA GeForce /, '') : 'CPU';
    $('#miniDot').className = 'dot ' + (state.backend.online ? 'on' : 'off');
  }

  /* ========================================================== BACKEND */

  function pollBackend() {
    Backend.status().then(function (s) {
      var was = state.backend.online;
      state.backend.online = true;
      state.backend.gpu = s.gpu;
      if (s.modelsDir) $('#engPath').textContent = s.modelsDir;
      if (s.host) { $('#stHost').textContent = s.host; $('#topCrumb').textContent = 'UNIT 31773 // ' + s.host + ' // LOCAL'; }
      if (!was) refreshModels();
    }, function () {
      state.backend.online = false;
    }).then(function () {
      var on = state.backend.online;
      $('#sbOnline').textContent = on ? 'ONLINE' : 'OFFLINE';
      $('#sbOnline').className = on ? 'on' : 'warn';
      $('#topState').textContent = on ? 'ENGINE ONLINE' : 'ENGINE OFFLINE';
      if (!state.busy) $('#topDot').className = 'dot ' + (on ? 'on' : 'off');
      $('#engDot').className = 'dot ' + (on ? 'on' : 'off');
      $('#engineChip').textContent = on ? 'ENGINE ONLINE' : 'ENGINE OFFLINE';
      $('#engineChip').className = 'chip ' + (on ? 'green' : '');
      $('#btnBackend').classList.toggle('ok', on);
      renderDevice();
      setTimeout(pollBackend, on ? 6000 : 3000);
    });
  }

  function restartBackend() {
    setBusy('Starting the engine');
    Backend.restart().then(function () {
      toast('Engine online.', 'ok');
      status('Engine online.');
      refreshModels();
    }).catch(fail).then(function () { setBusy(null); });
  }

  /* ============================================================ WIRING */

  var ACTIONS = {
    'quick-listen': function () { go('listen'); transcribe(); },
    'refresh-seq': function () { refreshSequence(); },
    'backend-restart': restartBackend,
    stop: function () { if (state.busy) { state.busy.cancelled = true; status('Stopping…', true); } },
    analyze: analyze,
    transcribe: transcribe,
    'open-advanced': openAdvanced,
    'pick-caption-file': function () {
      CEP.openDialog({ title: 'Captions file', types: ['srt', 'vtt'] }).then(function (p) { if (p[0]) $('#captionFilePath').value = p[0]; });
    },
    'load-caption-file': loadCaptionFile,
    'read-track': readTrack,
    'find-prev': function () { stepFind(-1); },
    'find-next': function () { stepFind(1); },
    'replace-one': replaceOne,
    'replace-all': replaceAll,
    'save-rule': function () {
      var f = $('#findInput').value, r = $('#replaceInput').value;
      if (!f) return toast('Type what to find first.', 'warn');
      addRule(f, r, state.settings.find.caseSensitive);
      $('#rulesBox').classList.remove('hide');
      toast('Rule saved: “' + esc(f) + '” → “' + esc(r) + '”. It runs after every transcription.', 'ok');
    },
    'toggle-rules': function () { $('#rulesBox').classList.toggle('hide'); },
    'add-rule': function () {
      addRule($('#ruleFind').value.trim(), $('#ruleReplace').value, $('#ruleCase').checked);
      $('#ruleFind').value = ''; $('#ruleReplace').value = '';
    },
    'run-rules': function () {
      if (!state.T) return;
      var n = X.applyRules(state.T, state.rules);
      X.timeCaptions(state.T, captionOpts());
      saveTranscript(); renderTranscript();
      toast(n + ' fixes applied.', n ? 'ok' : '');
    },
    'export-srt': exportSRT,
    apply: apply,
    'start-over': startOver,
    create: function () {
      var v = $('#createTarget').value;
      var t = v !== 'new' && state.seq ? state.seq.videoTracks.filter(function (x) { return String(x.index) === v; })[0] : null;
      if (t && t.clipCount) {
        confirmBox('V' + (t.index + 1) + ' is not empty',
          'V' + (t.index + 1) + ' already has <b>' + t.clipCount + '</b> clip' + (t.clipCount === 1 ? '' : 's') + (t.mogrtCount ? ' (' + t.mogrtCount + ' MOGRTs)' : '') + '. New captions overwrite whatever sits under them.<br><br><b>Replace</b> clears the caption MOGRTs in the range first, like Start Over. <b>Add</b> just lays the new captions on top.',
          'Replace', 'red').then(function (replace) {
          if (replace) createLayer(v, true);
          else modal('Add on top?', '<p style="font-size:14px;color:var(--text-2)">Lay the new captions on V' + (t.index + 1) + ' without clearing it?</p>', [
            { label: 'Cancel', cls: 'ghost' },
            { label: 'Add', cls: 'red', onClick: function () { createLayer(v, false); } }
          ]);
        });
        return;
      }
      createLayer(v, false);
    },
    'import-mogrt': function () { importMogrt(null, null); },
    'drop-open': function () { if (Store.persistent) Store.reveal(dropFolder()); else toast('Opening the folder works inside Premiere.', 'warn'); },
    'drop-rescan': function () { scanDropFolder(true); },
    'drop-choose': chooseDropFolder,
    'drop-default': function () { state.settings.dropFolder = ''; saveSettings(); renderDropInfo(); watchDropFolder(); scanDropFolder(true); },
    'read-selected': readSelected,
    'push-selected': pushSelected,
    'sync-all': function () { syncAll(); },
    'make-default': function () { makeDefault(); },
    'save-preset': savePreset,
    'add-custom-model': function () {
      var repo = $('#customRepo').value.trim();
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return toast('Use the Hugging Face form owner/name.', 'warn');
      Backend.post('/models/custom', { repo: repo, name: $('#customName').value.trim() }).then(function () {
        $('#customRepo').value = ''; $('#customName').value = '';
        refreshModels();
        toast('Added. Press Download on its card.', 'ok');
      }).catch(fail);
    },
    'modal-close': closeModal
  };

  function wire() {
    var dropSub = $('#dropSubfolders');
    if (dropSub) dropSub.onchange = function () {
      state.settings.dropSubfolders = dropSub.checked;
      saveSettings();
      if (dropSub.checked) scanDropFolder(true);
      else toast('Only MOGRTs at the top of the folder will be added. Ones already in your Library stay.', 'ok');
    };
    document.addEventListener('click', function (e) {
      var a = e.target.closest('[data-action]');
      if (a && ACTIONS[a.dataset.action]) { e.preventDefault(); ACTIONS[a.dataset.action](a); return; }
      var g = e.target.closest('[data-go]');
      if (g && !g.dataset.action) go(g.dataset.go);
    });
    $('#modal').addEventListener('mousedown', function (e) { if (e.target.id === 'modal') closeModal(); });
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); go('transcript'); $('#findInput').focus(); $('#findInput').select(); }
      if (e.key === 'Escape') closeModal();
    });

    var s = state.settings;
    // listen
    $$('input[name=src]').forEach(function (r) {
      r.checked = r.value === s.source;
      r.onchange = function () { s.source = r.value; saveSettings(); showSource(); };
    });
    segBind($('#rangeSeg'), s.range, function (v) { s.range = v; saveSettings(); });
    $('#modelSelect').onchange = function (e) { s.model = e.target.value; saveSettings(); renderModelSelect(); renderModels(); };
    $('#langSelect').value = s.language;
    $('#langSelect').onchange = function (e) { s.language = e.target.value; saveSettings(); renderModelSelect(); };
    $('#hintsInput').value = s.hints;
    $('#hintsInput').oninput = function (e) { s.hints = e.target.value; saveSettings(); };

    // transcript
    $('#findInput').addEventListener('input', onFindInput);
    $('#findInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); } });
    $('#replaceInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); if (e.ctrlKey) replaceAll(); else replaceOne(); } });
    $$('[data-tog]').forEach(function (b) {
      var k = b.dataset.tog;
      b.classList.toggle('on', !!s.find[k]);
      b.onclick = function () { s.find[k] = !s.find[k]; b.classList.toggle('on', s.find[k]); saveSettings(); state.find.cur = 0; renderTranscript(); };
    });
    segBind($('#txViewSeg'), s.txView, function (v) { s.txView = v; saveSettings(); renderTranscript(); });
    $('#txOnlyChanged').onchange = renderTranscript;
    $('#txLowConf').onchange = renderTranscript;

    // captions
    segBind($('#aspectSeg'), currentAspect(), function (v) {
      s.cap.aspect = v === aspectOfSeq() ? null : v;
      s.cap.charTab = null;
      capChanged(false); renderCaptions();
    });
    $$('input[name=lines]').forEach(function (r) { r.onchange = function () { s.cap.lines = +r.value; capChanged(false); renderCaptions(); }; });
    $('#line1Field').onchange = function (e) { s.cap.line1Field = e.target.value; saveSettings(); };
    $('#line2Field').onchange = function (e) { s.cap.line2Field = e.target.value; saveSettings(); };
    $('#presetSelect').onchange = function (e) { s.cap.presetId = e.target.value; saveSettings(); };
    segBind($('#charSeg'), s.cap.charTab || charTabFor(currentAspect()), function (v) {
      s.cap.charTab = v; saveSettings();
      $('#charRange').value = s.cap.chars[v]; $('#charVal').textContent = s.cap.chars[v]; rangeFill($('#charRange'));
    });
    $('#charRange').oninput = function (e) {
      var tab = s.cap.charTab || charTabFor(currentAspect());
      s.cap.chars[tab] = +e.target.value; $('#charVal').textContent = e.target.value; rangeFill(e.target); capChanged(true);
    };
    $('#optSingleWord').onchange = function (e) { s.cap.singleWord = e.target.checked; capChanged(true); };
    $('#optCaptionTrack').onchange = function (e) { s.cap.captionTrack = e.target.checked; saveSettings(); };
    $('#optFastPlace').onchange = function (e) { s.cap.fastPlace = e.target.checked; saveSettings(); };
    $('#pauseRange').oninput = function (e) { s.cap.pauseSplit = +e.target.value; $('#pauseVal').textContent = (+e.target.value).toFixed(2) + ' s'; rangeFill(e.target); capChanged(true); };
    $('#maxDurRange').oninput = function (e) { s.cap.maxDuration = +e.target.value; $('#maxDurVal').textContent = +e.target.value ? e.target.value + ' s' : 'off'; rangeFill(e.target); capChanged(true); };
    $('#optRemoveGaps').onchange = function (e) { s.cap.removeGaps = e.target.checked; capChanged(false); };
    $('#optRemovePunct').onchange = function (e) { s.cap.removePunctuation = e.target.checked; capChanged(false); };
    $('#optRemoveBreaks').onchange = function (e) { s.cap.removeLineBreaks = e.target.checked; capChanged(false); };
    $('#caseSelect').onchange = function (e) { s.cap.caseMode = e.target.value; capChanged(false); };
    $('#createTarget').onchange = function (e) { s.createTarget = e.target.value; saveSettings(); };
    $('#updateTarget').onchange = function (e) { s.updateTarget = e.target.value; saveSettings(); };
    $$('input[name=createRange]').forEach(function (r) { r.onchange = function () { s.createRange = r.value; saveSettings(); }; });
    $$('input[name=updateRange]').forEach(function (r) { r.onchange = function () { s.updateRange = r.value; saveSettings(); }; });
  }

  var FOLD_OPEN = { insert: true, lines: false, chars: false, post: false, create: true, update: true };

  function applyFolds() {
    var compact = document.body.classList.contains('compact');
    var saved = state.settings.folds || {};
    $$('.fold').forEach(function (f) {
      var k = f.dataset.fold;
      var open = saved[k] != null ? saved[k] : FOLD_OPEN[k] !== false;
      f.classList.toggle('closed', compact && !open);
    });
  }

  function wireFolds() {
    $$('.fold > .block-h').forEach(function (h) {
      h.addEventListener('click', function (e) {
        if (e.target.closest('button, select, input')) return;
        var f = h.parentNode;
        var willOpen = f.classList.contains('closed');
        state.settings.folds = state.settings.folds || {};
        state.settings.folds[f.dataset.fold] = willOpen;
        saveSettings();
        f.classList.toggle('closed', !willOpen);
      });
    });
  }

  function fitLayout() {
    var compact = window.innerWidth < 900;
    if (document.body.classList.contains('compact') !== compact) {
      document.body.classList.toggle('compact', compact);
      applyFolds();
    }
  }

  function showSource() {
    var v = state.settings.source;
    $('#srcAuto').classList.toggle('hide', v !== 'auto');
    $('#srcFile').classList.toggle('hide', v !== 'file');
    $('#srcTrack').classList.toggle('hide', v !== 'track');
  }

  function boot() {
    $$('svg.barcode').forEach(barcode);
    var dots = '';
    for (var i = 0; i < 36; i++) dots += '<i' + (i % 7 === 3 ? ' style="opacity:.35"' : '') + '></i>';
    $('#orbitDots').innerHTML = dots;
    if (window.EVDemo) window.EVDemo.seed(Store), state.library = Store.get('library', state.library), state.presets = Store.get('presets', []), state.rules = Store.get('rules', []);
    fitLayout();
    window.addEventListener('resize', debounce(fitLayout, 80));
    wire();
    wireFolds();
    applyFolds();
    showSource();
    renderModelSelect();
    renderDevice();
    Host.boot().then(function () { return refreshSequence(true); }).then(function () {
      if (window.EVDemo && !state.T) { state.T = window.EVDemo.preload(api); }
      renderSequence();
      updateDock();
      var hv = (location.hash.match(/view=(\w+)/) || [])[1];
      go(hv || state.settings.view || 'listen');
      if (window.EVDemo) status('Demo mode: running in a browser with sample data. Inside Premiere this panel drives your real timeline.');
    });
    pollBackend();
    if (Store.persistent) {
      watchDropFolder();
      setTimeout(function () { scanDropFolder(false); }, 1500);
    }
    if (CEP.available) {
      // keep the sequence fresh when the editor switches sequences
      CEP.on('com.adobe.csxs.events.ApplicationActivate', function () { refreshSequence(true); });
      setInterval(function () { if (!state.busy) refreshSequence(true); }, 8000);
      Backend.ensure().catch(function (e) { status('Engine not running: ' + esc(e.message)); });
    }
  }

  var api = { state: state, captionOpts: captionOpts, go: go };
  window.EVApp = api;
  document.addEventListener('DOMContentLoaded', boot);
})();
