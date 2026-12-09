/*
 * Eavesdrop transcript model.
 *
 * A transcript is a flat list of timed words. Every word belongs to one caption
 * (word.c). Editing a caption's text re-aligns its words so timings survive the
 * edit; this is what lets "Apply" rewrite caption text in place, and lets
 * "Start Over" re-cut captions from the edited words.
 *
 * Pure logic, no DOM. Loaded in the panel as window.EVT and in Node for tests.
 */
(function (root) {
  'use strict';

  var uid = (function () {
    var n = 0;
    return function (prefix) {
      n += 1;
      return (prefix || 'id') + '_' + Date.now().toString(36) + '_' + n.toString(36);
    };
  })();

  /* ---------------------------------------------------------------- words */

  function normToken(t) {
    return String(t || '')
      .toLowerCase()
      .replace(/[ً-ٰٟ]/g, '') // Arabic diacritics
      .replace(/[^\p{L}\p{N}']+/gu, '');
  }

  function tokenize(text) {
    return String(text || '')
      .replace(/\r\n?/g, '\n')
      .split(/\s+/)
      .filter(function (t) { return t.length > 0; });
  }

  function makeWord(t, s, e, extra) {
    var w = { id: uid('w'), t: t, s: round3(s), e: round3(Math.max(e, s)) };
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) w[k] = extra[k];
    return w;
  }

  function round3(x) { return Math.round(x * 1000) / 1000; }

  /**
   * Re-align edited text onto the old timed words.
   * Unchanged tokens keep their timings (and ids). Replaced runs share the
   * time span of the words they replaced; inserted words borrow a slice of
   * their neighbours' time.
   */
  function realign(oldWords, newText, spanStart, spanEnd) {
    var toks = tokenize(newText);
    var n = oldWords.length, m = toks.length;
    if (m === 0) return [];
    if (n === 0) {
      var s0 = spanStart || 0, e0 = spanEnd != null ? spanEnd : s0 + 0.3 * m;
      return spreadTokens(toks, s0, e0, {});
    }
    var a = oldWords.map(function (w) { return normToken(w.t); });
    var b = toks.map(normToken);

    // LCS table (captions and paragraphs are small, O(n*m) is fine)
    var dp = [];
    for (var i = 0; i <= n; i++) { dp.push(new Array(m + 1).fill(0)); }
    for (i = n - 1; i >= 0; i--) {
      for (var j = m - 1; j >= 0; j--) {
        dp[i][j] = (a[i] === b[j] && a[i] !== '') ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    var pairs = [];
    i = 0; j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j] && a[i] !== '') { pairs.push([i, j]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
      else j++;
    }
    pairs.push([n, m]); // sentinel

    var out = [];
    var pi = 0, pj = 0;
    pairs.forEach(function (pair) {
      var oi = pair[0], oj = pair[1];
      // gap: old[pi..oi) replaced by new[pj..oj)
      var oldGap = oldWords.slice(pi, oi);
      var newGap = toks.slice(pj, oj);
      if (newGap.length) {
        if (oldGap.length === newGap.length) {
          newGap.forEach(function (t, k) {
            var ow = oldGap[k];
            out.push(copyWord(ow, t));
          });
        } else if (oldGap.length) {
          var gs = oldGap[0].s, ge = oldGap[oldGap.length - 1].e;
          out = out.concat(spreadTokens(newGap, gs, ge, oldGap[0]));
        } else {
          // pure insertion between neighbours
          var prev = out.length ? out[out.length - 1] : null;
          var next = oi < n ? oldWords[oi] : null;
          var is, ie;
          if (prev && next) { is = prev.e; ie = Math.max(next.s, prev.e); }
          else if (prev) { is = prev.e; ie = spanEnd != null ? Math.max(spanEnd, prev.e) : prev.e + 0.25 * newGap.length; }
          else if (next) { ie = next.s; is = spanStart != null ? Math.min(spanStart, next.s) : Math.max(0, next.s - 0.25 * newGap.length); }
          else { is = spanStart || 0; ie = spanEnd || is + 0.25 * newGap.length; }
          if (ie - is < 0.05 * newGap.length) {
            // no room: steal half of the previous word (or next) so timings stay ordered
            if (prev) { var mid = (prev.s + prev.e) / 2; is = mid; ie = prev.e; prev.e = round3(mid); }
            else if (next) { is = next.s; ie = (next.s + next.e) / 2; }
          }
          out = out.concat(spreadTokens(newGap, is, ie, prev || next || {}));
        }
      }
      if (oi < n && oj < m) out.push(copyWord(oldWords[oi], toks[oj]));
      pi = oi + 1; pj = oj + 1;
    });
    return out;
  }

  function copyWord(ow, t) {
    var w = {};
    for (var k in ow) if (Object.prototype.hasOwnProperty.call(ow, k)) w[k] = ow[k];
    if (w.t !== t) { w.t = t; w.edited = true; }
    return w;
  }

  function spreadTokens(toks, s, e, like) {
    var span = Math.max(0, e - s);
    var weights = toks.map(function (t) { return Math.max(1, t.length); });
    var total = weights.reduce(function (x, y) { return x + y; }, 0);
    var cur = s;
    return toks.map(function (t, k) {
      var d = span * weights[k] / total;
      var w = makeWord(t, cur, cur + d, { edited: true });
      if (like && like.c) w.c = like.c;
      if (like && like.seg != null) w.seg = like.seg;
      if (like && like.spk != null) w.spk = like.spk;
      cur += d;
      return w;
    });
  }

  /* ------------------------------------------------------------ transcript */

  function create(words, meta) {
    meta = meta || {};
    var T = {
      version: 1,
      id: uid('tr'),
      created: new Date().toISOString(),
      sequenceId: meta.sequenceId || null,
      sequenceName: meta.sequenceName || '',
      language: meta.language || '',
      model: meta.model || '',
      range: meta.range || null,
      words: words.map(function (w) {
        var t = String(w.t != null ? w.t : w.word || '').trim();
        return makeWord(t, +w.s, +w.e, { p: w.p != null ? round3(+w.p) : undefined, seg: w.seg, spk: w.spk });
      }).filter(function (w) { return w.t.length; }),
      captions: [],
      binding: null,
      rulesApplied: []
    };
    return T;
  }

  function wordsOf(T, capId) {
    return T.words.filter(function (w) { return w.c === capId; });
  }

  function captionById(T, capId) {
    for (var i = 0; i < T.captions.length; i++) if (T.captions[i].id === capId) return T.captions[i];
    return null;
  }

  function rawText(words) {
    return words.map(function (w) { return w.t; }).join(' ');
  }

  function captionRawText(T, capId) { return rawText(wordsOf(T, capId)); }

  /** Replace one caption's text; timings are re-aligned inside the caption. */
  function editCaption(T, capId, newText) {
    var cap = captionById(T, capId);
    if (!cap) return false;
    var idx = [];
    T.words.forEach(function (w, i) { if (w.c === capId) idx.push(i); });
    var old = idx.map(function (i) { return T.words[i]; });
    if (rawText(old) === tokenize(newText).join(' ')) return false;
    var nw = realign(old, newText, cap.s, cap.e);
    nw.forEach(function (w) { w.c = capId; });
    T.words = spliceWords(T.words, capId, nw, cap.s);
    cap.edited = true;
    cap.dirty = true;
    return true;
  }

  /** Swap a caption's words for new ones, keeping everything else in order. */
  function spliceWords(words, capId, nw, atTime) {
    var out = [], placed = false;
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (w.c === capId) {
        if (!placed) { out = out.concat(nw); placed = true; }
        continue;
      }
      if (!placed && w.s >= atTime && !words.slice(i).some(function (x) { return x.c === capId; })) {
        out = out.concat(nw); placed = true;
      }
      out.push(w);
    }
    if (!placed) out = out.concat(nw);
    return out;
  }

  function insertionIndex(T, t) {
    for (var i = 0; i < T.words.length; i++) if (T.words[i].s >= t) return i;
    return T.words.length;
  }

  /** Paragraph view: edit a run of captions as one text block. */
  function editParagraph(T, capIds, newText) {
    var set = {};
    capIds.forEach(function (id) { set[id] = true; });
    var idx = [];
    T.words.forEach(function (w, i) { if (set[w.c]) idx.push(i); });
    if (!idx.length) return false;
    var old = idx.map(function (i) { return T.words[i]; });
    if (rawText(old) === tokenize(newText).join(' ')) return false;
    var first = captionById(T, capIds[0]), last = captionById(T, capIds[capIds.length - 1]);
    var nw = realign(old, newText, first ? first.s : old[0].s, last ? last.e : old[old.length - 1].e);
    // words keep their caption; inserted ones inherit from the previous word
    var lastC = capIds[0];
    nw.forEach(function (w) {
      if (w.c && set[w.c]) lastC = w.c; else w.c = lastC;
    });
    // a caption whose words were all moved/deleted stays (empty) so Apply can blank it
    T.words = T.words.slice(0, idx[0]).concat(nw, T.words.slice(idx[idx.length - 1] + 1));
    capIds.forEach(function (id) {
      var c = captionById(T, id);
      if (c) { c.dirty = true; c.edited = true; }
    });
    return true;
  }

  /* ---------------------------------------------------------- find/replace */

  function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function buildRegex(query, opts) {
    opts = opts || {};
    if (!query) return null;
    var src = opts.regex ? query : escapeRe(query);
    if (opts.wholeWord) src = '(?<![\\p{L}\\p{N}_])(?:' + src + ')(?![\\p{L}\\p{N}_])';
    try {
      return new RegExp(src, 'gu' + (opts.caseSensitive ? '' : 'i'));
    } catch (e) {
      return null;
    }
  }

  /** All matches across caption texts: [{capId, index, length, text}] */
  function findAll(T, query, opts) {
    var re = buildRegex(query, opts);
    var out = [];
    if (!re) return out;
    T.captions.forEach(function (cap) {
      var text = captionRawText(T, cap.id);
      re.lastIndex = 0;
      var m;
      while ((m = re.exec(text)) !== null) {
        if (m[0].length === 0) { re.lastIndex++; continue; }
        out.push({ capId: cap.id, index: m.index, length: m[0].length, text: m[0] });
      }
    });
    return out;
  }

  function preserveCase(match, repl, opts) {
    if (!opts || !opts.preserveCase || opts.caseSensitive) return repl;
    if (match === match.toUpperCase() && match !== match.toLowerCase()) return repl.toUpperCase();
    if (match[0] === match[0].toUpperCase() && match.slice(1) === match.slice(1).toLowerCase() && repl.length)
      return repl[0].toUpperCase() + repl.slice(1);
    return repl;
  }

  /** Replace one match (as returned by findAll). */
  function replaceOne(T, match, query, repl, opts) {
    var text = captionRawText(T, match.capId);
    if (text.substr(match.index, match.length) !== match.text) return false;
    var r;
    if (opts && opts.regex) {
      var re = buildRegex(query, opts);
      r = re ? match.text.replace(re, repl) : repl;
    } else {
      r = preserveCase(match.text, repl, opts);
    }
    var next = text.slice(0, match.index) + r + text.slice(match.index + match.length);
    return editCaption(T, match.capId, next);
  }

  /** Replace every match; returns the number of replacements. */
  function replaceAll(T, query, repl, opts) {
    var re = buildRegex(query, opts);
    if (!re) return 0;
    var count = 0;
    T.captions.forEach(function (cap) {
      var text = captionRawText(T, cap.id);
      re.lastIndex = 0;
      var next = text.replace(re, function () {
        count++;
        var m = arguments[0];
        if (opts && opts.regex) {
          // expand $1.. groups
          var groups = Array.prototype.slice.call(arguments, 1, -2);
          return repl.replace(/\$(\d)/g, function (_, d) { return groups[+d - 1] != null ? groups[+d - 1] : ''; });
        }
        return preserveCase(m, repl, opts);
      });
      if (next !== text) editCaption(T, cap.id, next);
    });
    return count;
  }

  /** Brand / spelling rules: [{find, replace, caseSensitive, wholeWord, regex, enabled}] */
  function applyRules(T, rules) {
    var total = 0;
    (rules || []).forEach(function (r) {
      if (r.enabled === false || !r.find) return;
      total += replaceAll(T, r.find, r.replace || '', {
        caseSensitive: !!r.caseSensitive,
        wholeWord: r.wholeWord !== false,
        regex: !!r.regex
      });
    });
    return total;
  }

  /* -------------------------------------------------------------- captions */

  var DEFAULT_CAPTION_OPTS = {
    maxChars: 42,         // per line
    lines: 1,             // 1 or 2
    maxDuration: 0,       // seconds, 0 = off
    pauseSplit: 0.6,      // split when silence between words is longer than this
    singleWord: false,
    minDuration: 0.4,
    removeGaps: true,
    gapMax: 1.5,          // gaps shorter than this are closed when removeGaps is on
    removePunctuation: false,
    removeLineBreaks: true,
    caseMode: 'asis'      // asis | upper | lower | title
  };

  function withDefaults(opts) {
    var o = {};
    for (var k in DEFAULT_CAPTION_OPTS) o[k] = DEFAULT_CAPTION_OPTS[k];
    for (k in (opts || {})) if (opts[k] !== undefined) o[k] = opts[k];
    o.lines = o.lines === 2 ? 2 : 1;
    return o;
  }

  var SENTENCE_END = /[.!?؟۔…]["'”’)]*$/;
  var CLAUSE_END = /[,;:،؛–—]["'”’)]*$/;

  /** Cut words into caption groups and assign word.c. Returns T.captions. */
  function buildCaptions(T, opts) {
    var o = withDefaults(opts);
    var cap = o.maxChars * o.lines;
    var groups = [];
    var cur = [];
    var curLen = 0;

    function flush() {
      if (cur.length) groups.push(cur);
      cur = []; curLen = 0;
    }

    T.words.forEach(function (w, i) {
      var prev = cur.length ? cur[cur.length - 1] : null;
      if (prev) {
        var addLen = curLen + 1 + w.t.length;
        var gap = w.s - prev.e;
        var dur = w.e - cur[0].s;
        if (o.singleWord) flush();
        else if (o.pauseSplit > 0 && gap >= o.pauseSplit) flush();
        else if (addLen > cap) flush();
        else if (o.maxDuration > 0 && dur > o.maxDuration) flush();
        else if (SENTENCE_END.test(prev.t) && curLen >= cap * 0.35) flush();
        else if (CLAUSE_END.test(prev.t) && curLen >= cap * 0.7) flush();
      }
      cur.push(w);
      curLen = curLen ? curLen + 1 + w.t.length : w.t.length;
    });
    flush();

    // avoid one-word orphans: pull a lonely last word back into the previous caption when it fits
    for (var g = 1; g < groups.length; g++) {
      var grp = groups[g], prevG = groups[g - 1];
      if (!o.singleWord && grp.length === 1 && rawText(prevG).length + 1 + grp[0].t.length <= cap &&
          grp[0].s - prevG[prevG.length - 1].e < o.pauseSplit && !SENTENCE_END.test(prevG[prevG.length - 1].t)) {
        prevG.push(grp[0]);
        groups.splice(g, 1);
        g--;
      }
    }

    T.captions = groups.map(function (ws, k) {
      var id = uid('c');
      ws.forEach(function (w) { w.c = id; });
      return { id: id, n: k + 1, s: ws[0].s, e: ws[ws.length - 1].e };
    });
    timeCaptions(T, o);
    T.captionOpts = o;
    return T.captions;
  }

  /** Re-derive caption in/out from their words and close gaps / enforce minimums. */
  function timeCaptions(T, opts) {
    var o = withDefaults(opts || T.captionOpts);
    var byCap = {};
    T.words.forEach(function (w) { (byCap[w.c] = byCap[w.c] || []).push(w); });
    T.captions.forEach(function (c) {
      var ws = byCap[c.id];
      if (ws && ws.length) { c.s = ws[0].s; c.e = ws[ws.length - 1].e; }
    });
    T.captions.sort(function (a, b) { return a.s - b.s; });
    for (var i = 0; i < T.captions.length; i++) {
      var c = T.captions[i], nx = T.captions[i + 1];
      if (c.e - c.s < o.minDuration) c.e = c.s + o.minDuration;
      if (nx) {
        if (o.removeGaps && nx.s - c.e > 0 && nx.s - c.e <= o.gapMax) c.e = nx.s;
        if (c.e > nx.s) c.e = Math.max(c.s + 0.05, nx.s);
      }
      c.s = round3(c.s); c.e = round3(c.e);
      c.n = i + 1;
    }
  }

  /** Final caption text as it goes into the MOGRT: [line1, line2?] */
  function captionLines(T, capId, opts) {
    var o = withDefaults(opts || T.captionOpts);
    var words = wordsOf(T, capId).map(function (w) { return w.t; });
    var text = words.join(' ');
    if (o.removePunctuation) text = stripPunctuation(text);
    text = applyCase(text, o.caseMode);
    if (o.lines === 2) return splitBalanced(text, o.maxChars);
    return [text];
  }

  function stripPunctuation(text) {
    return text
      .replace(/(^|\s)[^\p{L}\p{N}\s]+(?=\s|$)/gu, '$1')                       // lone symbols
      .replace(/[^\p{L}\p{N}\s'’\-%$#@&]+/gu, '')                          // other punctuation
      .replace(/(^|\s)['’\-]+|['’\-]+(?=\s|$)/g, '$1')               // stray quotes/dashes
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function applyCase(text, mode) {
    if (mode === 'upper') return text.toUpperCase();
    if (mode === 'lower') return text.toLowerCase();
    if (mode === 'title') return text.replace(/\p{L}[\p{L}'’]*/gu, function (w) { return w[0].toUpperCase() + w.slice(1).toLowerCase(); });
    return text;
  }

  function splitBalanced(text, maxChars) {
    if (text.length <= maxChars) return [text];
    var toks = text.split(' ');
    var best = null, bestScore = Infinity;
    for (var k = 1; k < toks.length; k++) {
      var a = toks.slice(0, k).join(' '), b = toks.slice(k).join(' ');
      var score = Math.abs(a.length - b.length) + (a.length > maxChars ? 1000 : 0) + (b.length > maxChars ? 1000 : 0);
      if (SENTENCE_END.test(toks[k - 1]) || CLAUSE_END.test(toks[k - 1])) score -= 6;
      if (a.length < b.length) score += 1; // prefer bottom-heavy? no: prefer top line slightly longer
      if (score < bestScore) { bestScore = score; best = [a, b]; }
    }
    return best || [text];
  }

  /* ----------------------------------------------------------- bindings */

  /**
   * After MOGRTs are created, remember which clip shows which caption.
   * items: [{c: capId, nodeId, s, e, text}]
   */
  function bind(T, binding) {
    T.binding = binding;
    T.captions.forEach(function (c) { c.dirty = false; });
  }

  /** What Apply would send to Premiere: only bound captions, never recreating deleted clips. */
  function applyPlan(T, opts) {
    if (!T.binding) return [];
    var o = withDefaults(opts || T.captionOpts);
    var plan = [];
    T.binding.items.forEach(function (it) {
      var cap = captionById(T, it.c);
      if (!cap) return;
      var lines = captionLines(T, cap.id, o);
      var text = o.lines === 2 ? lines.join('\r') : lines[0];
      plan.push({
        c: cap.id,
        nodeId: it.nodeId,
        s: it.s,
        e: it.e,
        line1: lines[0] || '',
        line2: lines[1] || '',
        text: text,
        changed: text !== it.text
      });
    });
    return plan;
  }

  function dirtyCount(T) {
    if (!T || !T.binding) return 0;
    return applyPlan(T).filter(function (p) { return p.changed; }).length;
  }

  /* ------------------------------------------------------------ SRT / VTT */

  function fmtTime(t, sep) {
    t = Math.max(0, t);
    var h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60);
    var ms = Math.round((t - Math.floor(t)) * 1000);
    if (ms === 1000) { ms = 0; s += 1; }
    return pad(h) + ':' + pad(m) + ':' + pad(s) + (sep || ',') + pad(ms, 3);
  }

  function pad(n, w) { n = String(n); while (n.length < (w || 2)) n = '0' + n; return n; }

  function toSRT(T, opts, offset) {
    offset = offset || 0;
    return T.captions.map(function (c, i) {
      var lines = captionLines(T, c.id, opts);
      return (i + 1) + '\n' + fmtTime(c.s + offset) + ' --> ' + fmtTime(c.e + offset) + '\n' + lines.join('\n') + '\n';
    }).join('\n');
  }

  function parseTime(s) {
    var m = String(s).trim().match(/(?:(\d+):)?(\d+):(\d+)[,.](\d+)/);
    if (!m) return NaN;
    return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+('0.' + m[4]));
  }

  /** Parse SRT or WebVTT into caption cues: [{s, e, text}] */
  function parseSubtitles(text) {
    var cues = [];
    var blocks = String(text).replace(/\r\n?/g, '\n').replace(/^﻿/, '').split(/\n{2,}/);
    blocks.forEach(function (b) {
      var lines = b.split('\n').filter(function (l) { return l.trim().length; });
      var ti = -1;
      for (var i = 0; i < lines.length; i++) if (lines[i].indexOf('-->') >= 0) { ti = i; break; }
      if (ti < 0) return;
      var parts = lines[ti].split('-->');
      var s = parseTime(parts[0]), e = parseTime(parts[1]);
      if (isNaN(s) || isNaN(e)) return;
      var body = lines.slice(ti + 1).join(' ').replace(/<[^>]+>/g, '').trim();
      if (body) cues.push({ s: s, e: e, text: body });
    });
    return cues;
  }

  /** Turn cues (from a file or an existing MOGRT track) into a transcript with one caption per cue. */
  function fromCues(cues, meta) {
    var words = [];
    var caps = [];
    cues.forEach(function (cue) {
      var toks = tokenize(cue.text);
      var id = uid('c');
      var ws = spreadTokens(toks, cue.s, cue.e, {});
      ws.forEach(function (w) { w.c = id; w.edited = false; });
      words = words.concat(ws);
      caps.push({ id: id, n: caps.length + 1, s: cue.s, e: cue.e });
    });
    var T = create([], meta);
    T.words = words;
    T.captions = caps;
    T.captionOpts = withDefaults({ removeGaps: false });
    return T;
  }

  /* ------------------------------------------------------------- display */

  function timecode(t, fps) {
    fps = fps || 30;
    var neg = t < 0; t = Math.abs(t);
    var f = Math.floor((t - Math.floor(t)) * fps + 1e-6);
    var s = Math.floor(t) % 60, m = Math.floor(t / 60) % 60, h = Math.floor(t / 3600);
    return (neg ? '-' : '') + pad(h) + ':' + pad(m) + ':' + pad(s) + ':' + pad(f);
  }

  function stats(T) {
    var edited = T.words.filter(function (w) { return w.edited; }).length;
    var low = T.words.filter(function (w) { return w.p != null && w.p < 0.5; }).length;
    return { words: T.words.length, captions: T.captions.length, edited: edited, lowConfidence: low };
  }

  var api = {
    uid: uid,
    tokenize: tokenize,
    normToken: normToken,
    realign: realign,
    create: create,
    wordsOf: wordsOf,
    captionById: captionById,
    captionRawText: captionRawText,
    editCaption: editCaption,
    editParagraph: editParagraph,
    buildRegex: buildRegex,
    findAll: findAll,
    replaceOne: replaceOne,
    replaceAll: replaceAll,
    applyRules: applyRules,
    buildCaptions: buildCaptions,
    timeCaptions: timeCaptions,
    captionLines: captionLines,
    stripPunctuation: stripPunctuation,
    splitBalanced: splitBalanced,
    bind: bind,
    applyPlan: applyPlan,
    dirtyCount: dirtyCount,
    toSRT: toSRT,
    parseSubtitles: parseSubtitles,
    fromCues: fromCues,
    timecode: timecode,
    fmtTime: fmtTime,
    stats: stats,
    DEFAULT_CAPTION_OPTS: DEFAULT_CAPTION_OPTS,
    withDefaults: withDefaults
  };

  // Inside Premiere the panel runs with Node enabled, so `module` exists there too:
  // always publish on window as well, or the panel would never see EVT.
  if (root) root.EVT = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
