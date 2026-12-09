/*
 * Eavesdrop - Premiere Pro host script (ExtendScript).
 * Called from the panel through EV_call(name, jsonArgs). Every function takes one
 * object and returns plain data; EV_call wraps it as {ok, data} / {ok:false, error}.
 */

/* ------------------------------------------------------------------ JSON */
if (typeof JSON !== 'object') { JSON = {}; }
(function () {
  'use strict';
  var rx_escapable = /[\\"\x00-\x1f\x7f-\x9f]/g;
  var meta = { '\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r', '"': '\\"', '\\': '\\\\' };
  function quote(s) {
    rx_escapable.lastIndex = 0;
    return rx_escapable.test(s) ? '"' + s.replace(rx_escapable, function (a) {
      var c = meta[a];
      return typeof c === 'string' ? c : '\\u' + ('0000' + a.charCodeAt(0).toString(16)).slice(-4);
    }) + '"' : '"' + s + '"';
  }
  function str(key, holder) {
    var value = holder[key];
    switch (typeof value) {
      case 'string': return quote(value);
      case 'number': return isFinite(value) ? String(value) : 'null';
      case 'boolean': return String(value);
      case 'object':
        if (!value) return 'null';
        var partial = [], i, v;
        if (Object.prototype.toString.apply(value) === '[object Array]') {
          for (i = 0; i < value.length; i += 1) partial[i] = str(i, value) || 'null';
          return '[' + partial.join(',') + ']';
        }
        for (var k in value) {
          if (Object.prototype.hasOwnProperty.call(value, k)) {
            v = str(k, value);
            if (v) partial.push(quote(k) + ':' + v);
          }
        }
        return '{' + partial.join(',') + '}';
    }
    return undefined;
  }
  if (typeof JSON.stringify !== 'function') {
    JSON.stringify = function (value) { return str('', { '': value }); };
  }
  if (typeof JSON.parse !== 'function') {
    JSON.parse = function (text) {
      // Input comes only from the Eavesdrop panel and from Premiere itself.
      return eval('(' + text + ')');
    };
  }
})();

var EV = EV || {};
var EV_TICKS = 254016000000;

function EV_call(name, argsJson) {
  try {
    if (typeof EV[name] !== 'function') throw new Error('Unknown host function ' + name);
    var args = argsJson ? JSON.parse(argsJson) : {};
    var data = EV[name](args);
    return JSON.stringify({ ok: true, data: data === undefined ? null : data });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e) + (e && e.line ? ' (line ' + e.line + ')' : '') });
  }
}

/* --------------------------------------------------------------- helpers */

EV.seq = function () {
  var s = app.project.activeSequence;
  if (!s) throw new Error('No active sequence. Open a sequence in Premiere first.');
  return s;
};

EV.ticksPerFrame = function (seq) {
  var tb = parseInt(seq.timebase, 10);
  return tb > 0 ? tb : Math.round(EV_TICKS / 30);
};

EV.snap = function (seq, seconds) {
  var tpf = EV.ticksPerFrame(seq);
  return Math.round((seconds * EV_TICKS) / tpf) * tpf;
};

EV.time = function (ticks) {
  var t = new Time();
  t.ticks = String(ticks);
  return t;
};

EV.secs = function (t) {
  if (!t) return 0;
  if (t.ticks !== undefined) return parseFloat(t.ticks) / EV_TICKS;
  return t.seconds || 0;
};

EV.nodeId = function (clip) {
  try { if (clip.nodeId) return String(clip.nodeId); } catch (e) {}
  return '';
};

EV.isMGT = function (clip) {
  try { return clip.isMGT ? clip.isMGT() : !!clip.getMGTComponent(); } catch (e) { return false; }
};

EV.mgtComponent = function (clip) {
  try { return clip.getMGTComponent(); } catch (e) { return null; }
};

EV.findParam = function (comp, name) {
  if (!comp) return null;
  var props = comp.properties;
  if (name) {
    try { var p = props.getParamForDisplayName(name); if (p) return p; } catch (e) {}
    for (var i = 0; i < props.numItems; i++) if (props[i].displayName === name) return props[i];
  }
  // auto: the first param whose value is source text
  for (var j = 0; j < props.numItems; j++) {
    var v = null;
    try { v = props[j].getValue(); } catch (e2) { continue; }
    if (EV.isTextValue(v)) return props[j];
  }
  // legacy MOGRTs expose plain strings
  for (var k = 0; k < props.numItems; k++) {
    var w = null;
    try { w = props[k].getValue(); } catch (e3) { continue; }
    if (typeof w === 'string' && w.length && w.charAt(0) !== '{') return props[k];
  }
  return null;
};

EV.isTextValue = function (v) {
  if (typeof v !== 'string') return false;
  if (v.charAt(0) === '{') {
    try { var o = JSON.parse(v); return o && o.textEditValue !== undefined; } catch (e) { return false; }
  }
  return false;
};

EV.getText = function (param) {
  var v = param.getValue();
  if (typeof v === 'string' && v.charAt(0) === '{') {
    try { var o = JSON.parse(v); if (o.textEditValue !== undefined) return String(o.textEditValue); } catch (e) {}
  }
  return v == null ? '' : String(v);
};

/** Write text into a Source Text param, keeping its font and style. */
EV.setText = function (param, text) {
  var v = param.getValue();
  if (typeof v === 'string' && v.charAt(0) === '{') {
    var o = JSON.parse(v);
    if (o.textEditValue !== undefined) {
      if (o.textEditValue === text) return false;
      o.textEditValue = text;
      EV.normaliseRuns(o, text.length);
      param.setValue(JSON.stringify(o), true);
      return true;
    }
  }
  if (v === text) return false;
  param.setValue(text, true);
  return true;
};

/** Style runs must cover the new text exactly, or Premiere drops the edit. */
EV.normaliseRuns = function (o, len) {
  if (!o.fontTextRunLength) return;
  var runs = o.fontTextRunLength.length;
  if (runs > 1) {
    for (var k in o) {
      if (!Object.prototype.hasOwnProperty.call(o, k) || k === 'fontTextRunLength') continue;
      var a = o[k];
      if (a && a.length === runs && typeof a !== 'string') o[k] = [a[0]];
    }
  }
  o.fontTextRunLength = [len];
};

EV.clipsOf = function (track) {
  var out = [];
  for (var i = 0; i < track.clips.numItems; i++) out.push(track.clips[i]);
  return out;
};

EV.videoTrack = function (seq, idx) {
  if (idx < 0 || idx >= seq.videoTracks.numTracks) throw new Error('Video track V' + (idx + 1) + ' does not exist.');
  return seq.videoTracks[idx];
};

/* -------------------------------------------------------------- sequence */

EV.ping = function () {
  return { version: '0.1.0', app: app.version, project: app.project ? app.project.name : '' };
};

EV.getSequenceInfo = function () {
  var seq = EV.seq();
  var tpf = EV.ticksPerFrame(seq);
  var fps = EV_TICKS / tpf;
  var w = 0, h = 0;
  try { var st = seq.getSettings(); w = st.videoFrameWidth; h = st.videoFrameHeight; } catch (e) {}
  if (!w) { try { w = seq.frameSizeHorizontal; h = seq.frameSizeVertical; } catch (e2) {} }
  var duration = parseFloat(seq.end) / EV_TICKS;
  var inP = 0, outP = duration;
  try { inP = EV.secs(seq.getInPointAsTime()); outP = EV.secs(seq.getOutPointAsTime()); } catch (e3) {
    try { inP = parseFloat(seq.getInPoint()); outP = parseFloat(seq.getOutPoint()); } catch (e4) {}
  }
  // Unset in/out points come back as sentinels far outside the sequence (e.g. -400000 s): clamp them.
  if (!(inP >= 0) || inP >= duration) inP = 0;
  if (!(outP > 0) || outP > duration) outP = duration;
  if (!(outP > inP)) { inP = 0; outP = duration; }

  var info = {
    id: String(seq.sequenceID),
    name: seq.name,
    fps: fps,
    width: w,
    height: h,
    duration: duration,
    inPoint: inP,
    outPoint: Math.min(outP, duration),
    playhead: EV.secs(seq.getPlayerPosition()),
    videoTracks: [],
    audioTracks: [],
    warnings: []
  };

  for (var v = 0; v < seq.videoTracks.numTracks; v++) {
    var vt = seq.videoTracks[v];
    var mg = 0, n = vt.clips.numItems;
    for (var c = 0; c < n; c++) if (EV.isMGT(vt.clips[c])) mg++;
    info.videoTracks.push({ index: v, name: vt.name || 'V' + (v + 1), clipCount: n, mogrtCount: mg });
  }

  for (var a = 0; a < seq.audioTracks.numTracks; a++) {
    var at = seq.audioTracks[a];
    var muted = false;
    try { muted = !!at.isMuted(); } catch (e5) {}
    var clips = [];
    for (var k = 0; k < at.clips.numItems; k++) {
      var clip = at.clips[k];
      var path = '';
      try { if (clip.projectItem) path = clip.projectItem.getMediaPath(); } catch (e6) {}
      var disabled = false;
      try { disabled = !!clip.disabled; } catch (e7) {}
      if (!path) { info.warnings.push(clip.name + ' on ' + (at.name || 'A' + (a + 1)) + ' is a nested or merged clip and is skipped.'); continue; }
      if (disabled) continue;
      var speed = 1;
      try { speed = clip.getSpeed(); if (clip.isSpeedReversed && clip.isSpeedReversed()) speed = -speed; } catch (e8) {}
      clips.push({
        name: clip.name,
        path: path,
        start: EV.secs(clip.start),
        end: EV.secs(clip.end),
        inPoint: EV.secs(clip.inPoint),
        speed: speed || 1
      });
    }
    info.audioTracks.push({ index: a, name: at.name || 'A' + (a + 1), label: at.name && !/^Audio \d+$/.test(at.name) ? at.name : '', muted: muted, clips: clips });
  }
  return info;
};

EV.setPlayhead = function (a) {
  var seq = EV.seq();
  seq.setPlayerPosition(String(EV.snap(seq, a.seconds)));
  return true;
};

EV.addVideoTrack = function () {
  var seq = EV.seq();
  var before = seq.videoTracks.numTracks;
  app.enableQE();
  var qs = qe.project.getActiveSequence();
  try {
    qs.addTracks(1, before, 0, 1, seq.audioTracks.numTracks, 0, 1, 0);
  } catch (e) {
    qs.addTracks(1, before, 0);
  }
  seq = app.project.activeSequence;
  if (seq.videoTracks.numTracks <= before) throw new Error('Premiere did not add a video track. Add one by hand and pick it in Add MOGRTs to.');
  return { index: seq.videoTracks.numTracks - 1 };
};

/* --------------------------------------------------------------- captions */

/** Apply style props (from Read selected / presets / defaults) to one MOGRT. */
EV.applyPropsTo = function (comp, props, report) {
  if (!comp || !props) return;
  for (var i = 0; i < props.length; i++) {
    var p = props[i];
    if (!p || p.type === 'group') continue;
    var param = null;
    try { param = comp.properties.getParamForDisplayName(p.name); } catch (e) {}
    if (!param) { if (report) report.missingParams[p.name] = 1; continue; }
    try {
      if (param.isTimeVarying && param.isTimeVarying()) { if (report) report.keyframed[p.name] = 1; continue; }
    } catch (e0) {}
    try {
      if (p.type === 'color') {
        var c = p.value;
        param.setColorValue(c[0], c[1], c[2], c[3], true);
      } else if (p.type === 'text') {
        // copy font & style, keep this clip's own words
        var cur = param.getValue();
        if (typeof cur === 'string' && cur.charAt(0) === '{' && p.value && typeof p.value === 'object') {
          var mine = JSON.parse(cur);
          var merged = {};
          for (var k in p.value) if (Object.prototype.hasOwnProperty.call(p.value, k)) merged[k] = p.value[k];
          merged.textEditValue = mine.textEditValue;
          EV.normaliseRuns(merged, String(mine.textEditValue || '').length);
          param.setValue(JSON.stringify(merged), true);
        }
      } else {
        param.setValue(p.value, true);
      }
    } catch (e2) {
      if (report) report.failedParams[p.name] = String(e2);
    }
  }
};

EV.writeCaption = function (comp, item, a) {
  var p1 = EV.findParam(comp, a.textParam);
  if (!p1) throw new Error('This MOGRT has no editable text field' + (a.textParam ? ' named "' + a.textParam + '"' : '') + '.');
  var changed = false;
  if (a.text2Param && a.text2Param !== a.textParam) {
    var p2 = EV.findParam(comp, a.text2Param);
    changed = EV.setText(p1, item.line1 || '') || changed;
    if (p2) changed = EV.setText(p2, item.line2 || '') || changed;
  } else {
    changed = EV.setText(p1, item.text || '');
  }
  return changed;
};

/*
 * Fast placement: import the MOGRT once, then place more copies of the project item
 * Premiere made for it (track.overwriteClip) instead of unpacking the .mogrt again for
 * every caption. Each copy is its own graphic, so text and timing are set per caption.
 * If copies can't be made or edited on this Premiere build, fall back to importMGT.
 */
EV._mgtItems = {}; // mogrtPath -> ProjectItem from the first import (kept between calls)
EV._fastOff = {};  // mogrtPath -> true once copying has failed here

EV.findNewClip = function (track, ticks, tpf, known) {
  // captions go in left to right, so the new clip is near the end of the track
  for (var i = track.clips.numItems - 1; i >= 0; i--) {
    var c = track.clips[i];
    var cs = parseFloat(c.start.ticks);
    if (cs < ticks - tpf * 2) break;
    if (Math.abs(cs - ticks) <= tpf && !known[EV.nodeId(c) || ('t' + cs)]) return c;
  }
  return null;
};

EV.placeCopy = function (seq, track, item, s, tpf, known) {
  if (!item) return null;
  try {
    track.overwriteClip(item, String(s / EV_TICKS));
  } catch (e) {
    return null;
  }
  return EV.findNewClip(track, s, tpf, known);
};

/**
 * Place caption MOGRTs. a = {mogrtPath, trackIndex, items:[{c,s,e,text,line1,line2}], textParam, text2Param, props, fast}
 */
EV.insertCaptions = function (a) {
  var seq = EV.seq();
  var f = new File(a.mogrtPath);
  if (!f.exists) throw new Error('MOGRT not found: ' + a.mogrtPath);
  var track = EV.videoTrack(seq, a.trackIndex);
  var tpf = EV.ticksPerFrame(seq);
  var key = f.fsName;
  var fast = a.fast !== false && !EV._fastOff[key];
  var created = [], errors = [];
  var report = { missingParams: {}, keyframed: {}, failedParams: {}, copied: 0, imported: 0, fastOff: '' };
  var known = {};
  var prev = null; // last caption placed: {clip, item, text, raw}, to check copies don't share text
  for (var i = 0; i < a.items.length; i++) {
    var it = a.items[i];
    try {
      var s = EV.snap(seq, it.s), e = EV.snap(seq, it.e);
      if (e - s < tpf) e = s + tpf;
      var clip = null, comp = null;
      if (fast && EV._mgtItems[key]) {
        clip = EV.placeCopy(seq, track, EV._mgtItems[key], s, tpf, known);
        comp = clip ? EV.mgtComponent(clip) : null;
        if (!clip || !comp || !EV.findParam(comp, a.textParam)) {
          if (clip) { try { clip.remove(false, true); } catch (er) {} }
          fast = false;
          if (clip) EV._fastOff[key] = true; // copies can't be edited: stop trying for this MOGRT
          else delete EV._mgtItems[key];    // the project item may be gone: import a fresh one next time
          report.fastOff = clip ? 'copies of this MOGRT have no editable text' : 'Premiere would not place a copy';
          clip = null; comp = null;
        }
      }
      var wasCopy = !!clip;
      if (clip) {
        report.copied++;
      } else {
        clip = seq.importMGT(key, String(s), a.trackIndex, 0);
        if (!clip) throw new Error('importMGT returned nothing');
        comp = EV.mgtComponent(clip);
        report.imported++;
        if (fast && !EV._mgtItems[key]) {
          var pi = null;
          try { pi = clip.projectItem; } catch (er2) {}
          if (pi) EV._mgtItems[key] = pi;
          else { fast = false; EV._fastOff[key] = true; report.fastOff = 'imported MOGRTs have no project item on this Premiere build'; }
        }
      }
      clip.end = EV.time(e);
      EV.applyPropsTo(comp, a.props, report);
      EV.writeCaption(comp, it, a);
      known[EV.nodeId(clip) || ('t' + parseFloat(clip.start.ticks))] = 1;
      // First two copies: make sure writing this caption did not also change the one before it (shared graphic).
      if (wasCopy && report.copied <= 2 && prev && prev.text !== (it.text || '')) {
        var p0 = EV.findParam(EV.mgtComponent(prev.clip), a.textParam);
        if (p0 && EV.getText(p0) !== prev.raw) {
          // Shared: take the copy out, import this caption properly, then put the previous text back.
          fast = false; EV._fastOff[key] = true; report.fastOff = 'copies shared their text';
          delete known[EV.nodeId(clip) || ('t' + parseFloat(clip.start.ticks))];
          try { clip.remove(false, true); } catch (er3) {}
          report.copied--;
          clip = seq.importMGT(key, String(s), a.trackIndex, 0);
          if (!clip) throw new Error('importMGT returned nothing');
          comp = EV.mgtComponent(clip);
          report.imported++;
          clip.end = EV.time(e);
          EV.applyPropsTo(comp, a.props, report);
          EV.writeCaption(comp, it, a);
          known[EV.nodeId(clip) || ('t' + parseFloat(clip.start.ticks))] = 1;
          EV.writeCaption(EV.mgtComponent(prev.clip), prev.item, a);
        }
      }
      var pf = EV.findParam(comp, a.textParam);
      prev = { clip: clip, item: it, text: it.text || '', raw: pf ? EV.getText(pf) : '' };
      created.push({ c: it.c, nodeId: EV.nodeId(clip), s: s / EV_TICKS, e: e / EV_TICKS, text: it.text });
    } catch (err) {
      errors.push({ c: it.c, error: String(err.message || err) });
    }
  }
  return { created: created, errors: errors, report: report };
};

/**
 * Rewrite caption text in place. Never moves, re-times or recreates clips.
 * a = {trackIndex, items:[{nodeId?, s, e, text, line1, line2, c}], textParam, text2Param, matchByTime}
 * Returns updated / missing nodeIds; with matchByTime also the links it made.
 */
EV.updateCaptions = function (a) {
  var seq = EV.seq();
  var track = EV.videoTrack(seq, a.trackIndex);
  var clips = EV.clipsOf(track);
  var byNode = {}, mgts = [];
  for (var i = 0; i < clips.length; i++) {
    if (!EV.isMGT(clips[i])) continue;
    mgts.push(clips[i]);
    var id = EV.nodeId(clips[i]);
    if (id) byNode[id] = clips[i];
  }
  var updated = [], unchanged = [], missing = [], linked = [], errors = [];
  var used = {};
  var haveIds = false;
  for (var hk in byNode) if (Object.prototype.hasOwnProperty.call(byNode, hk)) { haveIds = true; break; }
  for (var k = 0; k < a.items.length; k++) {
    var it = a.items[k];
    var clip = null;
    if (!a.matchByTime && it.nodeId) clip = byNode[it.nodeId] || null;
    if (!clip && (a.matchByTime || !it.nodeId)) clip = EV.bestOverlap(mgts, it.s, it.e, used);
    if (!clip && !a.matchByTime && !haveIds && it.s != null) {
      // older Premiere builds without nodeId: fall back to the original start time
      clip = EV.atStart(mgts, it.s, used, EV.ticksPerFrame(seq));
    }
    if (!clip) { missing.push(it.nodeId || it.c); continue; }
    var nid = EV.nodeId(clip);
    used[nid || (EV.secs(clip.start) + '')] = 1;
    try {
      var changed = EV.writeCaption(EV.mgtComponent(clip), it, a);
      (changed ? updated : unchanged).push(it.nodeId || nid);
      if (a.matchByTime) linked.push({ c: it.c, nodeId: nid, s: EV.secs(clip.start), e: EV.secs(clip.end), text: it.text });
    } catch (err) {
      errors.push({ nodeId: it.nodeId, error: String(err.message || err) });
    }
  }
  return { updated: updated, unchanged: unchanged, missing: missing, linked: linked, errors: errors };
};

EV.bestOverlap = function (clips, s, e, used) {
  var best = null, bestOv = 0;
  for (var i = 0; i < clips.length; i++) {
    var c = clips[i];
    var key = EV.nodeId(c) || (EV.secs(c.start) + '');
    if (used[key]) continue;
    var cs = EV.secs(c.start), ce = EV.secs(c.end);
    var ov = Math.min(ce, e) - Math.max(cs, s);
    if (ov > bestOv) { bestOv = ov; best = c; }
  }
  return bestOv > 0.04 ? best : null;
};

EV.atStart = function (clips, s, used, tpf) {
  for (var i = 0; i < clips.length; i++) {
    var c = clips[i];
    var key = EV.nodeId(c) || (EV.secs(c.start) + '');
    if (used[key]) continue;
    if (Math.abs(parseFloat(c.start.ticks) - s * EV_TICKS) <= tpf * 1.5) return c;
  }
  return null;
};

/** Start Over: remove caption MOGRTs on a track inside [rangeStart, rangeEnd). */
EV.clearTrackRange = function (a) {
  var seq = EV.seq();
  var track = EV.videoTrack(seq, a.trackIndex);
  var removed = 0;
  for (var i = track.clips.numItems - 1; i >= 0; i--) {
    var c = track.clips[i];
    if (a.onlyMogrt !== false && !EV.isMGT(c)) continue;
    var cs = EV.secs(c.start), ce = EV.secs(c.end);
    if (ce <= a.rangeStart + 0.001 || cs >= a.rangeEnd - 0.001) continue;
    c.remove(false, true);
    removed++;
  }
  return { removed: removed };
};

/** Read the text of every MOGRT on a track (to edit an existing caption layer). */
EV.readTrackCaptions = function (a) {
  var seq = EV.seq();
  var track = EV.videoTrack(seq, a.trackIndex);
  var cues = [];
  for (var i = 0; i < track.clips.numItems; i++) {
    var c = track.clips[i];
    if (!EV.isMGT(c)) continue;
    var p = EV.findParam(EV.mgtComponent(c), a.textParam);
    if (!p) continue;
    var text = EV.getText(p).replace(/[\r\n]+/g, ' ');
    cues.push({ s: EV.secs(c.start), e: EV.secs(c.end), text: text, nodeId: EV.nodeId(c) });
  }
  return { cues: cues };
};

/* ------------------------------------------------------------- properties */

EV.describeParam = function (p) {
  var name = p.displayName;
  var v;
  try { v = p.getValue(); } catch (e) { return { name: name, type: 'group' }; }
  if (v === undefined || v === null || v === '') {
    return { name: name, type: 'group' };
  }
  if (typeof v === 'string') {
    if (v.charAt(0) === '{') {
      try { var o = JSON.parse(v); if (o.textEditValue !== undefined) return { name: name, type: 'text', value: o }; } catch (e2) {}
    }
    return { name: name, type: 'string', value: v };
  }
  if (typeof v === 'boolean') return { name: name, type: 'checkbox', value: v };
  if (/colou?r/i.test(name)) {
    try { var cv = p.getColorValue(); if (cv && cv.length >= 4) return { name: name, type: 'color', value: [cv[0], cv[1], cv[2], cv[3]] }; } catch (e3) {}
  }
  if (typeof v === 'number') return { name: name, type: 'number', value: v };
  if (v && v.length === 2) return { name: name, type: 'vector', value: [v[0], v[1]] };
  if (v && v.length >= 3) return { name: name, type: 'vector', value: [v[0], v[1]] };
  return { name: name, type: 'string', value: String(v) };
};

EV.selectedMGTs = function (seq) {
  var sel = seq.getSelection();
  var out = [];
  for (var i = 0; i < sel.length; i++) if (EV.isMGT(sel[i])) out.push(sel[i]);
  return out;
};

EV.trackIndexOf = function (seq, clip) {
  var id = EV.nodeId(clip);
  for (var v = 0; v < seq.videoTracks.numTracks; v++) {
    var t = seq.videoTracks[v];
    for (var i = 0; i < t.clips.numItems; i++) {
      var c = t.clips[i];
      if (id ? EV.nodeId(c) === id : (c.start.ticks === clip.start.ticks && c.name === clip.name)) return v;
    }
  }
  return -1;
};

EV.readSelectedMogrt = function () {
  var seq = EV.seq();
  var sel = EV.selectedMGTs(seq);
  if (!sel.length) throw new Error('Select one caption MOGRT on the timeline first.');
  var clip = sel[0];
  var comp = EV.mgtComponent(clip);
  var props = [];
  for (var i = 0; i < comp.properties.numItems; i++) props.push(EV.describeParam(comp.properties[i]));
  return { name: clip.name, trackIndex: EV.trackIndexOf(seq, clip), nodeId: EV.nodeId(clip), props: props, selectedCount: sel.length };
};

/** Sync All / presets. a = {target:'selected'|'track', trackIndex, props, skipNodeId} */
EV.applyProps = function (a) {
  var seq = EV.seq();
  var clips = [];
  if (a.target === 'selected') clips = EV.selectedMGTs(seq);
  else {
    var t = EV.videoTrack(seq, a.trackIndex);
    for (var i = 0; i < t.clips.numItems; i++) if (EV.isMGT(t.clips[i])) clips.push(t.clips[i]);
  }
  var report = { missingParams: {}, keyframed: {}, failedParams: {} };
  var applied = 0, failed = 0;
  for (var k = 0; k < clips.length; k++) {
    if (a.skipNodeId && EV.nodeId(clips[k]) === a.skipNodeId) { applied++; continue; }
    try { EV.applyPropsTo(EV.mgtComponent(clips[k]), a.props, report); applied++; } catch (e) { failed++; }
  }
  return { applied: applied, failed: failed, report: report };
};

/* ------------------------------------------------------------ caption track */

EV.importCaptionTrack = function (a) {
  var seq = EV.seq();
  var f = new File(a.srtPath);
  if (!f.exists) throw new Error('Caption file missing: ' + a.srtPath);
  var root = app.project.rootItem;
  var before = {};
  for (var i = 0; i < root.children.numItems; i++) before[root.children[i].nodeId] = 1;
  app.project.importFiles([f.fsName], true, root, false);
  var item = null;
  for (var j = 0; j < root.children.numItems; j++) {
    var ch = root.children[j];
    if (!before[ch.nodeId]) { item = ch; break; }
  }
  if (!item) throw new Error('Premiere did not import the caption file.');
  var fmt = (typeof Sequence !== 'undefined' && Sequence.CAPTION_FORMAT_SUBTITLE !== undefined) ? Sequence.CAPTION_FORMAT_SUBTITLE : undefined;
  if (fmt !== undefined) seq.createCaptionTrack(item, 0, fmt); else seq.createCaptionTrack(item, 0);
  return { ok: true, name: item.name };
};
