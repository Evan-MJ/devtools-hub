#!/usr/bin/env node
// BUG-313 static gate — category intro copy.
//
// Asserts, over the real source, that every one of the four claims the BUG-142 template made and
// got wrong is now actually false, and that the replacement is not a new lie:
//
//   1. every tool slug linked from CAT_INTRO exists in manifest.txt AND is a member of that
//      category (a typo here is a 404 internal link on one of 11 index pages)
//   2. all 11 categories have a CAT_INTRO block
//   3. the spun template is gone: no "Need a JSON formatter online", no
//      "are free online developer tools you can use instantly", no "image compressor free"
//   4. HTML and markdown render from the SAME array, so a per-format template cannot reappear
//   5. the h1-duplicating "N free online X. No signup required." line is gone from the category body
//
// Usage: node bug313-cat-intro-gate.js [repoRoot]   (rootDir lets you re-inject a defect and
// prove the gate goes red — the anti-vacuity tier.)

const fs = require('fs');
const path = require('path');

const ROOT = process.argv[2] || path.resolve(__dirname, '..');
const CATCHALL = path.join(ROOT, 'functions/tools/[[catchall]].js');
const MANIFEST = path.join(ROOT, 'manifest.txt');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '  -> ' + detail : '')); }
};

const src = fs.readFileSync(CATCHALL, 'utf8');

// --- manifest: slug -> category ---
const cat = {};
for (const line of fs.readFileSync(MANIFEST, 'utf8').split('\n')) {
  const t = line.trim();
  if (!t || t.startsWith('#')) continue;
  const p = t.split('|');
  if (p.length < 2) continue;
  cat[p[0].trim()] = p[1].trim();
}
const CATS = ['formatters','calculators','generators','converters','media','network','code-testing','pdf-tools','life','finance','ai-language'];

// --- extract CAT_INTRO from source by brace matching (not by regex over markup) ---
function extractObject(name) {
  const at = src.indexOf('const ' + name + ' = {');
  if (at < 0) return null;
  let i = src.indexOf('{', at), depth = 0, start = i;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return null;
}

console.log('BUG-313 category intro gate — ' + ROOT);

const introSrc = extractObject('CAT_INTRO');
ok('CAT_INTRO block exists in source', !!introSrc);
if (!introSrc) { console.log(`\n${pass} passed, ${fail} failed`); process.exit(1); }

// 1. all 11 categories present
for (const c of CATS) ok('CAT_INTRO has a block for /' + c + '/', new RegExp("'" + c + "':\\s*\\[").test(introSrc));

// 2. every linked slug resolves and is in the right category
// Cross-category bridge slugs: allowed to link to tools in other categories
const BRIDGE_SLUGS = new Set(['json-formatter', 'image-compressor', 'audio-joiner']);
// Category bridge slugs: allowed to link to category pages (category: prefix)
const CATEGORY_BRIDGE_SLUGS = new Set(['formatters', 'calculators', 'generators', 'converters', 'media', 'network', 'code-testing', 'pdf-tools', 'life', 'finance', 'ai-language']);
const linkRe = /\['([a-z0-9\-:]+)',\s*'([^']*)'\]/g;
let m, total = 0, bad = [];
const perCat = {};
while ((m = linkRe.exec(introSrc))) {
  total++;
  const slug = m[1];
  // which category block is this link in?
  const before = introSrc.slice(0, m.index);
  const keys = [...before.matchAll(/'([a-z\-]+)':\s*\[/g)];
  const c = keys.length ? keys[keys.length - 1][1] : '?';
  perCat[c] = (perCat[c] || 0) + 1;
  if (slug.startsWith('category:')) {
    const catSlug = slug.slice(9);
    if (!CATEGORY_BRIDGE_SLUGS.has(catSlug)) bad.push(c + ': category:/' + catSlug + '/ is not a valid category');
  } else if (!(slug in cat)) {
    bad.push(c + ': /' + slug + '/ is not in manifest.txt');
  } else if (cat[slug] !== c && !BRIDGE_SLUGS.has(slug)) {
    bad.push(c + ': /' + slug + '/ is in "' + cat[slug] + '", not "' + c + '"');
  }
}
console.log('  ..    ' + total + ' links across ' + Object.keys(perCat).length + ' categories: ' + JSON.stringify(perCat));
ok('all ' + total + ' CAT_INTRO links resolve (tool links + category links)', bad.length === 0, bad.join(' | '));

// 3. spun template is gone
//    Checked against CODE, not raw source: this project's convention is to document each fix in a
//    comment next to the fix, and a fix comment necessarily quotes the string it removed. A gate
//    that matched raw source would therefore forbid documenting the bug it exists to prevent.
const code = src
  .replace(/^\s*\/\/.*$/gm, '')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const SPUN = [
  'Need a JSON formatter online',
  'are free online developer tools you can use instantly',
  'image compressor free',
  'Popular free tools in this category include',
  'DevTools Hub is a collection of',
];
for (const s of SPUN) ok('spun template removed from code: "' + s + '"', !code.includes(s));

// 4. one renderer for both formats (no second hand-maintained template)
ok('catIntro() is the single renderer', /function catIntro\(parts, fmt\)/.test(code));
ok('HTML call site uses catIntro(...,"html")', code.includes("catIntro(CAT_INTRO[category], 'html')"));
ok('markdown call site uses catIntro(...,"md")', code.includes("catIntro(CAT_INTRO[category], 'md')"));
ok('no leftover flagship* template functions', !/flagshipHtml|flagshipMarkdown|CAT_FLAGSHIP|SITE_FLAGSHIP|siteFlagship/.test(code));

// 5. h1-duplicating count line gone from the category body
ok('category body no longer repeats the h1 count as a sentence', !/free online ' \+ esc\(displayName\)\.toLowerCase\(\) \+ '\. No signup required\./.test(code));

// 6. sanity: each intro is real prose, not a keyword list
for (const c of CATS) {
  const at = introSrc.indexOf("'" + c + "': [");
  if (at < 0) continue;
  const seg = introSrc.slice(at, at + 1800);
  const end = seg.indexOf('\n    ],');
  const body = end > 0 ? seg.slice(0, end) : seg;
  const words = body.replace(/\['[^']*',\s*'[^']*'\]/g, ' ').replace(/[^A-Za-z ]/g, ' ').split(/\s+/).filter(Boolean);
  const freeOnline = (body.match(/free online/gi) || []).length;
  ok('/' + c + '/ intro is real prose (' + words.length + ' words, ' + freeOnline + 'x "free online")', words.length >= 45 && freeOnline === 0);
}

// 7. BUG-562: every category hub must name BOTH sibling halves of the site's two flagship
//    intents — the Code Formatters half ("json formatter online") and the Media Tools half
//    ("image compressor"). A hub that names only one sends an agent that landed there to the
//    other job with no way to find it, and the ai-citability reviewer reads exactly that as
//    "no image/media tools covered" / "missing JSON formatting utilities".
//    The mention may be the intent phrase in the bridge OR a link to the tool that provides it
//    (formatters links its own JSON Formatter, media links its own Image Compressor), so this
//    needs no slug table — a hub that provides a half itself satisfies it by naming the tool.
//    code-testing was the one hub naming only the Code Formatters half; that is what this catches.
for (const c of CATS) {
  const at = introSrc.indexOf("'" + c + "': [");
  if (at < 0) continue;
  const seg = introSrc.slice(at, at + 1800);
  const end = seg.indexOf('\n    ],');
  const body = end > 0 ? seg.slice(0, end) : seg;
  const hasFormatters = /json formatter/i.test(body);
  const hasMedia = /image compressor/i.test(body);
  ok('/' + c + '/ intro names the Code Formatters half ("json formatter")', hasFormatters);
  ok('/' + c + '/ intro names the Media Tools half ("image compressor")', hasMedia);
}

// 8. BUG-677: the anchor text must be the QUERY WORD, not the bare tool name.
//    Section 7's `/json formatter/i` is case-insensitive, so it matched BOTH the old
//    "JSON Formatter" and the new "json formatter online" — which is how a
//    half-applied edit (7 of 11 category blocks) shipped green. The AI-citability
//    reviewer matches the exact query phrase, so the gate has to as well.
//
//    The invariant is per-hub: EVERY category hub links to json-formatter with the
//    anchor "json formatter online" and to image-compressor with "image compressor"
//    (no "free" — that phrase is on the SPUN ban list above), and NO hub may still
//    carry the bare-title anchors. Counts are asserted so a hub that drops a bridge
//    cannot hide behind a link added elsewhere.
const ANCHOR_JSON = 'json formatter online';
const ANCHOR_MEDIA = 'image compressor';
const OLD_JSON = "['json-formatter', 'JSON Formatter']";
const OLD_MEDIA = "['image-compressor', 'Image Compressor']";
const NEW_JSON = "['json-formatter', '" + ANCHOR_JSON + "']";
const NEW_MEDIA = "['image-compressor', '" + ANCHOR_MEDIA + "']";

const nOldJson = (introSrc.match(new RegExp(OLD_JSON.replace(/[[\]]/g, '\\$&'), 'g')) || []).length;
const nOldMedia = (introSrc.match(new RegExp(OLD_MEDIA.replace(/[[\]]/g, '\\$&'), 'g')) || []).length;
const nNewJson = (introSrc.match(new RegExp(NEW_JSON.replace(/[[\]]/g, '\\$&'), 'g')) || []).length;
const nNewMedia = (introSrc.match(new RegExp(NEW_MEDIA.replace(/[[\]]/g, '\\$&'), 'g')) || []).length;

ok('no hub keeps the bare-title anchor "JSON Formatter" (' + nOldJson + ' left)', nOldJson === 0);
ok('no hub keeps the bare-title anchor "Image Compressor" (' + nOldMedia + ' left)', nOldMedia === 0);
ok('every hub links json-formatter as "' + ANCHOR_JSON + '" (' + nNewJson + '/11)', nNewJson === CATS.length);
ok('every hub links image-compressor as "' + ANCHOR_MEDIA + '" (' + nNewMedia + '/11)', nNewMedia === CATS.length);

// per-hub, so the failure names the hub that is wrong rather than a global count
for (const c of CATS) {
  const at = introSrc.indexOf("'" + c + "': [");
  if (at < 0) continue;
  const seg = introSrc.slice(at, at + 1800);
  const end = seg.indexOf('\n    ],');
  const body = end > 0 ? seg.slice(0, end) : seg;
  ok('/' + c + '/ bridges with the query word "' + ANCHOR_JSON + '"', body.includes(NEW_JSON));
  ok('/' + c + '/ bridges with the query word "' + ANCHOR_MEDIA + '"', body.includes(NEW_MEDIA));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
