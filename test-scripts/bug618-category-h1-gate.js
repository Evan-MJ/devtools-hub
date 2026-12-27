#!/usr/bin/env node
// BUG-618 gate — a category hub's <h1> must say its keyword ONCE.
//
// WHY
// The 2026-12-27 review bot's [CONTENT QUALITY SCORES] block scored 7 of the 11 category hubs
// and named the same defect on six of them:
//
//   /tools/formatters/  90/100  "H1 repeats the primary keyword phrase \"Code Formatters\" twice
//                                  within the same heading"
//   /tools/generators/  87/100  "H1 repeats 'Generators' redundantly"
//   /tools/network/     85/100  "Title and H1 are near-duplicates with repeated 'Network Tools'
//                                  keyword"
//   /tools/converters/  86/100  "H1 nearly duplicates title tag, reducing keyword diversity"
//   /tools/ai-language/ 84/100  "H1 closely duplicates title tag with minimal semantic variation"
//   /tools/code-testing/ 87/100 "H1 duplicates the primary keyword phrase from the title tag"
//   /tools/calculators/ 86/100  "H1 closely duplicates title tag, limiting long-tail semantic
//                                  coverage"
//
// The cause was one constant map. libs/category-copy.js published CAT_H1_NOUNS, and nine of the
// eleven entries were a COPY of the category's own display name, so the template
// ("Category Name — N Free Online [noun phrase]") printed the keyword phrase twice in one
// heading:
//
//   <h1>Code Formatters — 14 Free Online Code Formatters</h1>
//
// A heading is the one element on the page a reader and a crawler both read as the page's
// subject; saying it twice is keyword stuffing, not coverage.
//
// THE TWO RULES
//  1. REPETITION — no word of the category's display name may appear twice in its <h1>.
//  2. NEAR-DUPLICATE — the words of the H1's tail phrase may not also appear in the <title>.
//     The title already carries the category's keyword list (CAT_TITLE_KEYWORDS); reusing it in
//     the H1 is what made the two headings near-identical strings.
//
// Both are decidable from the served bytes, so the instrument is the REAL onRequest of
// functions/tools/[[catchall]].js with a stubbed ASSETS (BUG-303's lesson: the handler can exist
// and the page still publish the old string). The rules live in a pure function so the
// anti-vacuity tier can feed it the pre-fix headings and watch the same checker go red.
//
// ANTI-VACUITY
// Tier [C] feeds the checker the PRE-FIX heading of every category and asserts it flags exactly
// the nine whose old tail repeated their display name — and leaves `life` and `finance` green,
// because those two never repeated anything ("Daily Life — 37 Free Online Everyday Utilities",
// "Money & Markets — 25 Free Online Finance Tools"). A checker that flags those two too would
// be measuring something else.
//
// Usage: node bug618-category-h1-gate.js [rootDir]
//   rootDir defaults to the site tree. Pass a tree with the fix stripped to prove the gate
//   goes red.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(process.argv[2] || path.join(import.meta.dirname, '..'));
const failures = [];
let checks = 0;
const ok = (cond, msg) => { checks++; if (!cond) failures.push(msg); return cond; };

// ── the rules, as pure functions over data ───────────────────────────────────
// Words that carry no topic: the site chrome every title and heading carries, the count, and
// the connecting words. They are excluded so the comparison is about CONTENT words.
const CHROME = new Set(['free', 'online', 'tools', 'devtools', 'hub', 'the', 'and', 'a', 'an',
  'of', 'for', 'with', 'to', 'in', 'on', 'by']);
const wordsOf = (s) => String(s).toLowerCase().match(/[a-z0-9+#]+/g) || [];
const contentWords = (s) => wordsOf(s).filter((w) => !CHROME.has(w) && !/^\d+$/.test(w));

/**
 * The rule, as a pure function so the anti-vacuity tier can feed it a broken pair.
 * @returns {string[]} the violations; empty means the heading is clean.
 */
export function h1Violations({ h1, title, label, tail }) {
  const v = [];
  const h1Words = wordsOf(h1);
  const labelWords = [...new Set(contentWords(label))];

  // Rule 1 — the display name must not be repeated inside the heading.
  for (const w of labelWords) {
    const n = h1Words.filter((x) => x === w).length;
    if (n > 1) v.push(`the display name's word "${w}" appears ${n} times in the <h1>`);
  }

  // Rule 2 — the heading and the title must not say the same words twice over.
  const titleWords = new Set(contentWords(title));
  for (const w of new Set(contentWords(tail))) {
    if (titleWords.has(w)) v.push(`the <h1> tail word "${w}" also appears in the <title>`);
  }
  for (const w of new Set(contentWords(h1))) {
    if (!labelWords.includes(w) && titleWords.has(w)) {
      v.push(`the <h1> word "${w}" also appears in the <title>`);
    }
  }
  return v;
}

// ── in-memory Pages runtime (same shape as bug359-category-desc-gate.js) ─────
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const readFile = (p) => fs.promises.readFile(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));

async function importFn(rel) {
  return import(pathToFileURL(path.join(ROOT, rel)).href + '?t=' + Date.now());
}

function ctxFor(pathname, accept) {
  const url = 'https://tools.scoreroute.com' + pathname;
  return {
    params: {},
    request: new Request(url, { headers: accept ? { Accept: accept } : {} }),
    next: async () => new Response('NEXT', { status: 404 }),
    env: {
      ASSETS: {
        async fetch(u) {
          const rel = new URL(u).pathname.replace(/^\//, '') || 'index.html';
          const cands = [rel, rel.replace(/\/$/, '') + '/index.html', rel + 'index.html'];
          for (const c of cands) {
            if (c.endsWith('/') || c === '') continue;
            if (exists(c)) return new Response(await readFile(c), { status: 200 });
          }
          return new Response(exists('index.html') ? await readFile('index.html') : '',
            { status: 200, headers: { 'X-Spa-Fallback': '1' } });
        }
      }
    }
  };
}

const attr = (html, re) => { const m = html.match(re); return m ? m[1] : null; };
const decode = (s) => String(s).replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]*);/gi, (m, e) => {
  if (e[0] === '#') {
    const n = e[0] === 'x' || e[0] === 'X' ? parseInt(e.slice(1), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : m;
  }
  return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–' })[e.toLowerCase()] ?? m;
});
const plain = (s) => decode(String(s).replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
const h1Of = (html) => plain(attr(html, /<h1[^>]*>([\s\S]*?)<\/h1>/) || '');
const titleOf = (html) => plain(attr(html, /<title[^>]*>([\s\S]*?)<\/title>/) || '');

const { CAT_LABELS, CAT_H1_NOUNS, CAT_TITLE_KEYWORDS } = await importFn('libs/category-copy.js');
const { parseManifest } = await importFn('libs/manifest.js');
const catchall = await importFn('functions/tools/[[catchall]].js');
const CATS = Object.keys(CAT_LABELS);

const catCount = {};
for (const t of parseManifest(await readFile('manifest.txt'))) {
  catCount[t.category] = (catCount[t.category] || 0) + 1;
}

ok(CATS.length === 11, `CAT_LABELS has ${CATS.length} categories, expected 11`);
ok(Object.keys(CAT_H1_NOUNS || {}).length === CATS.length,
  `CAT_H1_NOUNS has ${Object.keys(CAT_H1_NOUNS || {}).length} entries, expected ${CATS.length} — a new category would publish a mangled heading`);

console.log(`BUG-618 gate — root: ${ROOT}`);

// ── [A] the 11 category pages, served by the real Function ───────────────────
console.log('\n[A] the 11 category hubs');
for (const cat of CATS) {
  const res = await catchall.onRequest(ctxFor(`/tools/${cat}/`));
  const html = await res.text();
  const label = CAT_LABELS[cat];
  const tail = CAT_H1_NOUNS[cat];
  const h1 = h1Of(html);
  const title = titleOf(html);

  ok(res.status === 200, `/tools/${cat}/ — the Function answered ${res.status}`);
  ok(!!h1, `/tools/${cat}/ — no <h1> in the served HTML`);
  ok((html.match(/<h1[\s>]/gi) || []).length === 1, `/tools/${cat}/ — the page has more than one <h1>`);
  ok(!!title, `/tools/${cat}/ — no <title> in the served HTML`);
  if (!h1 || !title) continue;

  // The count is the catalogue's, and it is the only number the heading carries (BUG-617's rule).
  const nums = (h1.match(/\b\d+\b/g) || []).map(Number);
  ok(nums.length > 0 && nums.every((n) => n === catCount[cat]),
    `/tools/${cat}/ — the <h1> does not carry the catalogue's count (${catCount[cat]})\n    ${h1}`);
  ok(!/\{count\}/.test(h1), `/tools/${cat}/ — an unresolved {count} placeholder reached the <h1>`);

  // The heading must be the lib's shape: label + count + "Free Online " + the lib's tail.
  ok(h1 === `${label} — ${catCount[cat]} Free Online ${tail}`,
    `/tools/${cat}/ — the <h1> is not the lib's shape\n    h1:   ${JSON.stringify(h1)}\n    want: ${JSON.stringify(`${label} — ${catCount[cat]} Free Online ${tail}`)}`);

  // The rules.
  const v = h1Violations({ h1, title, label, tail });
  ok(v.length === 0,
    `/tools/${cat}/ — the <h1> violates the keyword rules\n    h1:  ${JSON.stringify(h1)}\n    why: ${v.join('; ')}`);

  // The tail must not recycle the title's keyword list — that is what made the two headings
  // near-identical strings.
  const kw = (CAT_TITLE_KEYWORDS[cat] || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const tailWords = new Set(contentWords(tail));
  for (const k of kw) {
    ok(!tailWords.has(contentWords(k)[0] || ''),
      `/tools/${cat}/ — the <h1> tail repeats the title's keyword "${k}"\n    tail: ${tail}`);
  }
}

// ── [B] the .md mirror carries the same heading ──────────────────────────────
console.log('\n[B] the .md mirrors');
for (const cat of CATS) {
  const res = await catchall.onRequest(ctxFor(`/tools/${cat}/.md`));
  const md = await res.text();
  ok(res.status === 200 && md.startsWith('# '), `/tools/${cat}/.md — did not render (status ${res.status})`);
  const mdH1 = md.split('\n')[0].replace(/^#\s*/, '').trim();
  const html = await (await catchall.onRequest(ctxFor(`/tools/${cat}/`))).text();
  ok(mdH1 === h1Of(html),
    `/tools/${cat}/.md — the mirror's heading differs from the page's\n    md:   ${JSON.stringify(mdH1)}\n    html: ${JSON.stringify(h1Of(html))}`);
}

// ── [C] anti-vacuity — the PRE-FIX headings must go red ──────────────────────
// The nine categories whose old tail was a copy of their own display name. `life` and
// `finance` are NOT in this list — their old headings never repeated anything, and a checker
// that flags those two would be measuring something else.
console.log('\n[C] anti-vacuity — the pre-fix headings');
const PRE_FIX_TAILS = {
  'formatters': 'Code Formatters',
  'calculators': 'Calculators',
  'generators': 'Generators',
  'converters': 'Converters',
  'media': 'Media Tools',
  'network': 'Network Tools',
  'code-testing': 'Code Testing Tools',
  'pdf-tools': 'PDF Tools',
  'ai-language': 'AI Language Tools',
};
const NEVER_REPEATED = ['life', 'finance'];
for (const cat of CATS) {
  const label = CAT_LABELS[cat];
  const oldTail = PRE_FIX_TAILS[cat];
  if (!oldTail) {
    // life / finance — the old heading was already clean, and must stay clean.
    const oldH1 = `${label} — ${catCount[cat]} Free Online ${cat === 'life' ? 'Everyday Utilities' : 'Finance Tools'}`;
    const v = h1Violations({
      h1: oldH1,
      title: `${label}: ${CAT_TITLE_KEYWORDS[cat]} - ${catCount[cat]} Tools | DevTools Hub`,
      label,
      tail: cat === 'life' ? 'Everyday Utilities' : 'Finance Tools',
    });
    ok(v.length === 0,
      `/tools/${cat}/ — the checker flags the old heading, but that heading never repeated anything\n    h1: ${JSON.stringify(oldH1)}\n    why: ${v.join('; ')}`);
    continue;
  }
  const oldH1 = `${label} — ${catCount[cat]} Free Online ${oldTail}`;
  const v = h1Violations({
    h1: oldH1,
    title: `${label}: ${CAT_TITLE_KEYWORDS[cat]} - ${catCount[cat]} Tools | DevTools Hub`,
    label,
    tail: oldTail,
  });
  ok(v.length > 0,
    `/tools/${cat}/ — the pre-fix heading is NOT caught — the gate cannot see this defect\n    h1: ${JSON.stringify(oldH1)}`);
}

// ── report ───────────────────────────────────────────────────────────────────
console.log(`\ncategory H1: ${CATS.length} categories · checks: ${checks} · FAIL: ${failures.length}`);
failures.forEach((f) => console.log('  ✗ FAIL ' + f));
if (failures.length === 0) {
  for (const cat of CATS) console.log(`  ✓ /tools/${cat}/ — ${CAT_LABELS[cat]} — ${catCount[cat]} Free Online ${CAT_H1_NOUNS[cat]}`);
}
console.log('');
if (failures.length) process.exit(1);
