// Run: node tests/transcript.test.js
const assert = require('assert');
const T_ = require('../extension/js/transcript.js');

function sample() {
  const text = 'so i think play is the best brand i have ever used. play makes it easy, and i love it. thank you';
  let t = 0;
  const words = text.split(' ').map((w) => { const s = t; t += 0.3 + w.length * 0.03; const e = t; t += 0.05; return { t: w, s, e, p: 0.9 }; });
  // a long pause before "thank"
  const k = words.findIndex((w) => w.t === 'thank');
  for (let i = k; i < words.length; i++) { words[i].s += 2; words[i].e += 2; }
  return T_.create(words, { sequenceId: 'seq1' });
}

let tests = 0;
function test(name, fn) { fn(); tests++; console.log('ok -', name); }

test('builds captions within char limit and splits on pause', () => {
  const T = sample();
  T_.buildCaptions(T, { maxChars: 20, lines: 1 });
  T.captions.forEach((c) => assert(T_.captionRawText(T, c.id).length <= 20, T_.captionRawText(T, c.id)));
  const last = T.captions[T.captions.length - 1];
  assert.strictEqual(T_.captionRawText(T, last.id), 'thank you');
  for (let i = 1; i < T.captions.length; i++) assert(T.captions[i].s >= T.captions[i - 1].e - 1e-9, 'no overlaps');
});

test('replace all i -> I as a whole word only', () => {
  const T = sample();
  T_.buildCaptions(T, { maxChars: 42 });
  const n = T_.replaceAll(T, 'i', 'I', { caseSensitive: true, wholeWord: true });
  assert.strictEqual(n, 3);
  const all = T.words.map((w) => w.t).join(' ');
  assert(all.includes('so I think') && all.includes('easy,') && !/\bi\b/.test(all));
});

test('brand fix keeps timings for untouched words', () => {
  const T = sample();
  T_.buildCaptions(T, { maxChars: 42 });
  const before = T.words.filter((w) => w.t === 'best')[0];
  const n = T_.replaceAll(T, 'play', 'Plae', { wholeWord: true, preserveCase: false });
  assert.strictEqual(n, 2);
  const after = T.words.filter((w) => w.t === 'best')[0];
  assert.strictEqual(before.s, after.s);
  assert.strictEqual(before.id, after.id);
  const plae = T.words.filter((w) => w.t === 'Plae');
  assert.strictEqual(plae.length, 2);
  assert(plae.every((w) => w.e > w.s));
});

test('multi-word replace and insertions realign', () => {
  const T = sample();
  T_.buildCaptions(T, { maxChars: 42 });
  const cap = T.captions[0];
  const old = T_.captionRawText(T, cap.id);
  T_.editCaption(T, cap.id, old.replace('the best brand', 'honestly the very best brand'));
  const ws = T_.wordsOf(T, cap.id);
  for (let i = 1; i < ws.length; i++) assert(ws[i].s >= ws[i - 1].s - 1e-9, 'ordered ' + ws.map((w) => w.t + '@' + w.s).join(' '));
  assert(T_.captionRawText(T, cap.id).includes('honestly the very best brand'));
});

test('apply plan only covers bound captions and skips deleted clips', () => {
  const T = sample();
  T_.buildCaptions(T, { maxChars: 30 });
  const items = T.captions.map((c, i) => ({ c: c.id, nodeId: 'n' + i, s: c.s, e: c.e, text: T_.captionLines(T, c.id)[0] }));
  items.splice(1, 1); // user deleted the 2nd MOGRT in Premiere -> binding loses it after Apply sync
  T_.bind(T, { trackIndex: 2, items });
  assert.strictEqual(T_.dirtyCount(T), 0);
  T_.replaceAll(T, 'play', 'Plae', { wholeWord: true });
  const plan = T_.applyPlan(T);
  assert.strictEqual(plan.length, T.captions.length - 1);
  assert(plan.some((p) => p.changed));
});

test('two-line balanced split', () => {
  const lines = T_.splitBalanced('this is a fairly long caption that needs two lines', 30);
  assert.strictEqual(lines.length, 2);
  assert(lines.every((l) => l.length <= 30));
});

test('remove punctuation keeps apostrophes', () => {
  assert.strictEqual(T_.stripPunctuation("Hello, world! It's fine - ok."), "Hello world It's fine ok");
});

test('SRT round trip', () => {
  const T = sample();
  T_.buildCaptions(T, { maxChars: 30 });
  const srt = T_.toSRT(T);
  const cues = T_.parseSubtitles(srt);
  assert.strictEqual(cues.length, T.captions.length);
  const T2 = T_.fromCues(cues);
  assert.strictEqual(T2.captions.length, cues.length);
});

test('paragraph edit keeps caption membership', () => {
  const T = sample();
  T_.buildCaptions(T, { maxChars: 20 });
  const ids = T.captions.slice(0, 3).map((c) => c.id);
  const text = ids.map((id) => T_.captionRawText(T, id)).join(' ');
  T_.editParagraph(T, ids, text.replace('play', 'Plae').replace('the best', 'the absolute best'));
  ids.forEach((id) => assert(T_.wordsOf(T, id).length > 0));
  assert(T.words.some((w) => w.t === 'absolute' && ids.includes(w.c)));
});

test('arabic text tokenizes and replaces', () => {
  const T = T_.create([{ t: 'مرحبا', s: 0, e: 0.5 }, { t: 'بكم', s: 0.5, e: 1 }]);
  T_.buildCaptions(T, {});
  assert.strictEqual(T_.replaceAll(T, 'بكم', 'جميعا', { wholeWord: true }), 1);
});

console.log(`\n${tests} tests passed`);
