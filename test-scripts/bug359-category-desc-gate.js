#!/usr/bin/env node
// BUG-359 gate — every sentence of every category page's meta description must BE a sentence.
//
// WHY
// The 2026-10-15 review bot scored /tools/code-testing/ 75/100 with one note: "Meta description
// ends abruptly with 'Built for.'". Live, it published:
//
//   "… math problems, and typing. Built for. Browse all 17 free online code testing."
//
// Two fragments in one string, and the audit named the page while the class was all 11:
// `smartTruncate()` cut the blurb at the last WORD inside a character budget, so wherever the
// budget fell mid-sentence the half-sentence was published as if it were one. That string reaches
// <meta name="description">, og:description, twitter:description, the JSON-LD description, the
// visible lead paragraph and the .md mirror — what Google shows and what an agent reads.
// BUG-352's gate covers `manifest.txt` field 6 (346 tools); this covers CAT_DESCRIPTIONS (11 pages).
//
// WHAT THIS RULE IS NOT
// Same lower bound BUG-352 declares: it rejects a description whose LAST sentence ends on a word
// that cannot end an English sentence here (`no.`, `with.`, `life.`, `markets.`, …). It is a
// KNOWN-GOOD list, not a live checker — see bug352-manifest-desc-gate.js, which owns that
// predicate. Widening it flags the hundreds of correct descriptions that legitimately end on a
// content noun ("Works offline."), which is worse than missing some.
//
// INSTRUMENT CHOICES (each one has bitten a previous round — see AGENTS.md)
//  - The rule is modelled by EXERCISING the real `onRequest` of functions/tools/[[catchall]].js and
//    functions/llms.txt.js with a stubbed ASSETS, then reading the strings out of the real
//    response. Not a grep for a function name: BUG-303's lesson is that the handler can exist and
//    the page still publish the old string.
//  - The blurb is asserted to be IDENTICAL on all three surfaces (category HTML, /tools/.md,
//    llms.txt), not merely present on each. A source grep for "is the blurb hardcoded twice" is
//    NOT an instrument: its needle has to be built from the value being checked, so it can only
//    ever find a copy that already agrees — i.e. a green assertion that cannot go red. That was
//    written, measured, and deleted. The defect was a duplicate that was *used*, so the sound
//    check is behavioural: render the surfaces and compare the strings.
//
// WHERE THIS GATE STOPS (say it out loud rather than widening the rule)
// It is a LOWER BOUND, same as BUG-352's. Tier-1 anti-vacuity proves it: restoring the word cut
// reds 5 of 11 — but `code-testing`, the page the audit named, comes back as
// "…Built for everyday coding." and is NOT caught, because `coding` is a content noun and
// ~300 correct descriptions also end on one. So this gate catches the next no/with/and-shaped
// defect, not the next noun-shaped one. Widening it would flag correct pages, which is worse.
//  - The three surfaces (category HTML, /tools/.md, llms.txt) must agree on the blurb text, not
//    merely each contain something plausible.
//
// Usage: node bug359-category-desc-gate.js [rootDir]
//   rootDir defaults to ../../devtools-hub. Pass a tree copy with the fix stripped to prove the
//   gate goes red.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(process.argv[2] || path.join(import.meta.dirname, '..'));
const failures = [];
let checks = 0;
const ok = (cond, msg) => { checks++; if (!cond) failures.push(msg); return cond; };

// ── BUG-352's fragment predicate, reused not reinvented ───────────────────────
// Words that cannot be the last word of a complete sentence here. Deliberately excludes `free`
// ("No signup, 100% free." is correct) and every content noun.
const TAIL = new Set(['no', 'not', 'and', 'or', 'with', 'for', 'to', 'in', 'on', 'at', 'the',
  'a', 'an', 'of', 'by', 'from', 'per', 'plus', 'minus', 'vs', 'than', 'we', 'cannot', 'built-in',
  'built', 'life', 'language', 'markets', 'testing', 'your', 'our', 'each', 'both', 'one']);
const MIN_DESC = 120;  // BUG-361 — see the assertion below. Same floor as bug352's gate.
const MAX_DESC = 155;

function fragmentOf(desc) {
  const sentences = desc.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length < 2) return null;
  // judge every sentence but the last? No — judge EVERY sentence: a description whose MIDDLE
  // sentence is a fragment ("… and typing. Built for. Browse all 17 …") is the exact live string.
  for (const s of sentences) {
    const words = s.match(/[A-Za-z0-9+']+/g) || [];
    const tail = words.length ? words[words.length - 1].toLowerCase() : '';
    if (TAIL.has(tail)) return { sentence: s, tail };
  }
  return null;
}

// ── in-memory Pages runtime (same shape as bug356-accept-markdown-gate.js) ─────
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
          // No static file: Pages serves the SPA index.html fallback. BUG-303's trap — a check
          // that trusts r.ok here reads the HOMEPAGE and reports a clean, wrong page.
          return new Response(exists('index.html') ? await readFile('index.html') : '',
            { status: 200, headers: { 'X-Spa-Fallback': '1' } });
        }
      }
    }
  };
}

const attr = (html, re) => { const m = html.match(re); return m ? m[1] : null; };

// ── [A] the 11 category pages, served by the real Function ─────────────────────
const { CAT_DESCRIPTIONS, CAT_NOUNS, CAT_META_DESCRIPTIONS } = await importFn('libs/category-copy.js');
const catchall = await importFn('functions/tools/[[catchall]].js');
const CATS = Object.keys(CAT_DESCRIPTIONS);
ok(CATS.length === 11, `CAT_DESCRIPTIONS has ${CATS.length} categories, expected 11`);
ok(Object.keys(CAT_NOUNS || {}).length === CATS.length,
  `CAT_NOUNS has ${Object.keys(CAT_NOUNS || {}).length} entries, expected ${CATS.length} — a new category would otherwise publish a mangled suffix`);

// BUG-361: every blurb is truncated by TWO different budgets on two different surfaces, and only
// the category page's budget (155 - suffix - 1) was ever asserted. llms.txt calls
// sentenceTruncate(d, 100) — a FLAT 100, unrelated to the suffix length. Two of the three blurbs
// this gate had been green through sit at 94 and 87, and the third was lengthened to 107 to clear
// the 120 floor on the category page, which pushed it straight past the *other* budget: llms.txt
// came back "Convert units, currencies, time zones, file formats and text encodings in one click,
// right" — the BUG-359 fragment, one surface over, with every other assertion here still green
// (the fragment has no `...`, and fragmentOf() needs 2 sentences to judge). The invariant that
// makes it impossible is decidable from the data: if the FIRST SENTENCE fits inside the budget,
// sentenceTruncate always lands on its boundary and can never word-cut.
const LLMS_BUDGET = 100;
for (const cat of CATS) {
  const first = CAT_DESCRIPTIONS[cat].split(/(?<=\.)\s+/)[0];
  ok(first.length <= LLMS_BUDGET,
    `/llms.txt — ${cat} first sentence is ${first.length} chars, over the ${LLMS_BUDGET}-char budget, so sentenceTruncate() word-cuts it into a fragment\n    ${first}`);
}

// ── BUG-617: the tool COUNT, read from the catalogue ──────────────────────────
// The category page's <title> and <h1> have always derived their count from manifest.txt, but the
// meta description carried a HAND-TYPED copy of the same number, and nothing compared them. So
// adding exif-remover to media (74 -> 75) left /tools/media/ publishing "75 Free Online Tools" in
// its title and "74 tools" twice in its description — the page contradicting itself inside its own
// <head>, on a surface Google shows as the snippet and every agent reads. The production suite
// caught it (it compares the suffix count with /api/tools); this local gate did not, because it
// only checked the SHAPE of the suffix ("Browse all <digits> free online <noun>.") and never the
// VALUE. The number is the whole point.
//
// One manifest parser for every reader (BUG-513) — libs/manifest.js, not a second copy here.
const { parseManifest } = await importFn('libs/manifest.js');
const catCount = {};
for (const t of parseManifest(await readFile('manifest.txt'))) {
  catCount[t.category] = (catCount[t.category] || 0) + 1;
}
for (const cat of CATS) {
  ok(!!catCount[cat], `manifest.txt has no tools in category "${cat}" — the category page would publish an empty list`);
}

// Every STANDALONE number in a published category description must be the category's tool count.
// Standalone = not part of a word, so "Base64" and "JSON-CSV" do not count. That makes the rule
// one line instead of a list of known-count strings, and it covers the count in the middle of the
// sentence as well as the one in the suffix.
const standaloneNumbers = (s) => (s.match(/\b\d+\b/g) || []).map(Number);

// The TEMPLATE must not carry a typed-in count: `{count}` is resolved from the manifest at render
// time, so it cannot drift. A literal number in here is the defect this whole tier exists for.
ok(Object.keys(CAT_META_DESCRIPTIONS || {}).length === CATS.length,
  `CAT_META_DESCRIPTIONS has ${Object.keys(CAT_META_DESCRIPTIONS || {}).length} entries, expected ${CATS.length}`);
for (const cat of CATS) {
  const tpl = (CAT_META_DESCRIPTIONS || {})[cat] || '';
  ok(!!tpl, `CAT_META_DESCRIPTIONS has no entry for "${cat}"`);
  ok(tpl.includes('{count}'),
    `/tools/${cat}/ — CAT_META_DESCRIPTIONS has no {count} placeholder, so the tool count is typed in and can drift\n    ${tpl}`);
  ok(standaloneNumbers(tpl).length === 0,
    `/tools/${cat}/ — CAT_META_DESCRIPTIONS types a literal number instead of {count}\n    ${tpl}`);
}

const rendered = {};
for (const cat of CATS) {
  const res = await catchall.onRequest(ctxFor(`/tools/${cat}/`));
  const html = await res.text();

  const desc = attr(html, /<meta name="description" content="([^"]*)"/);
  const og = attr(html, /<meta property="og:description" content="([^"]*)"/);
  const tw = attr(html, /<meta name="twitter:description" content="([^"]*)"/);

  ok(!!desc, `/tools/${cat}/ — no <meta name="description"> in the served HTML`);
  if (!desc) continue;
  rendered[cat] = { desc, html };

  ok(desc.length <= MAX_DESC, `/tools/${cat}/ — description is ${desc.length} chars, over ${MAX_DESC}`);
  // BUG-361: this gate had a ceiling and no floor. `core/meta-description` warns at BOTH ends
  // (< 120 and > 160), and its predicate is a plain length compare — so a description that is too
  // short is the same kind of finding as one that is too long, and this gate could not see it.
  // Three pages sat under the floor for months (media 114 / converters 119 / pdf-tools 111) and the
  // audit named only `/tools/converters/`. Same MIN as bug352-manifest-desc-gate.js, which owns the
  // 346 tool descriptions; this owns the 11 category ones. Neither window is enforced anywhere else.
  ok(desc.length >= MIN_DESC, `/tools/${cat}/ — description is ${desc.length} chars, under ${MIN_DESC} (core/meta-description warns below 120)\n    ${desc}`);
  // The floor is only reachable by the RENDERER if the first sentence survives its budget: over
  // `155 - len(suffix) - 1` there is no sentence boundary to land on and sentenceTruncate() falls
  // back to a word cut — BUG-359's own defect. Assert the shape that keeps the sentence alive.
  ok(!/\.\.\.$|,\s*$/.test(desc), `/tools/${cat}/ — description looks word-cut (ellipsis or trailing comma)\n    ${desc}`);
  ok(desc === og, `/tools/${cat}/ — og:description differs from <meta name="description">\n    meta: ${desc}\n    og:   ${og}`);
  ok(desc === tw, `/tools/${cat}/ — twitter:description differs from <meta name="description">\n    meta: ${desc}\n    tw:   ${tw}`);

  const frag = fragmentOf(desc);
  ok(!frag, `/tools/${cat}/ — description ends a sentence on "${frag ? frag.tail : ''}." (fragment)\n    ${JSON.stringify(frag ? frag.sentence : '')}\n    full: ${desc}`);

  // BUG-617: the count this description publishes must be the catalogue's count — in the middle of
  // the sentence as well as in the suffix. media published "74" twice while the title said 75.
  for (const n of standaloneNumbers(desc)) {
    ok(n === catCount[cat],
      `/tools/${cat}/ — description publishes the number ${n}, but manifest.txt has ${catCount[cat]} tools in this category\n    ${desc}`);
  }
  // …and the title and the H1, which derive their count, must agree with it.
  const title = attr(html, /<title>([^<]*)<\/title>/);
  const h1 = attr(html, /<h1[^>]*>([^<]*)<\/h1>/);
  ok(!!title && standaloneNumbers(title).every(n => n === catCount[cat]),
    `/tools/${cat}/ — <title> does not carry the catalogue's count (${catCount[cat]})\n    ${title}`);
  ok(!!h1 && standaloneNumbers(h1).every(n => n === catCount[cat]),
    `/tools/${cat}/ — <h1> does not carry the catalogue's count (${catCount[cat]})\n    ${h1}`);
  // A placeholder that reached a published surface is worse than a wrong number: it tells the
  // reader the page is broken.
  ok(!/\{count\}/.test(desc) && !/\{count\}/.test(title || '') && !/\{count\}/.test(h1 || ''),
    `/tools/${cat}/ — an unresolved {count} placeholder reached the page\n    ${desc}`);

  // The suffix is the sentence BUG-352's rule judges hardest, so assert its shape directly:
  // "Browse all 17 free online code testing." — a noun phrase, a real count, a full stop.
  const noun = CAT_NOUNS[cat];
  const m = desc.match(/ Browse all (\d+) free online ([A-Za-z][A-Za-z ]*[A-Za-z])\.$/);
  ok(!!m, `/tools/${cat}/ — description does not end "Browse all N free online <noun>."\n    got: ${JSON.stringify(desc.slice(-70))}`);
  if (m) {
    ok(m[2] === noun,
      `/tools/${cat}/ — suffix noun "${m[2]}" is not CAT_NOUNS' "${noun}" (the two would drift)`);
    ok(Number(m[1]) === catCount[cat],
      `/tools/${cat}/ — the suffix says ${m[1]} tools, manifest.txt has ${catCount[cat]}`);
  }
  ok(!/[&<]|&amp;|&#\d+;/.test(desc.slice(desc.indexOf('Browse all'))),
    `/tools/${cat}/ — suffix carries a raw HTML entity\n    got: ${desc.slice(desc.indexOf('Browse all'))}`);

  // The visible lead paragraph and the JSON-LD description must carry the same blurb as
  // <head>, or the page contradicts itself to a reader who scrolls.
  ok(html.includes(CAT_DESCRIPTIONS[cat].slice(0, 60)),
    `/tools/${cat}/ — the blurb in <head> does not appear in the body/JSON-LD`);

  // The CollectionPage JSON-LD description must be the same string. It used to be a template
  // ("Code Testing - 17 free online developer tools on DevTools Hub."), so an agent reading
  // structured data got strictly less copy than a human reading the meta tag.
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => m[1]);
  for (const b of blocks) {
    try { JSON.parse(b); } catch (e) { ok(false, `/tools/${cat}/ — a JSON-LD block does not parse: ${e.message}`); }
  }
  const cp = blocks.map(b => { try { return JSON.parse(b); } catch { return null; } })
    .flatMap(j => Array.isArray(j && j['@graph']) ? j['@graph'] : [j])
    .find(n => n && n['@type'] === 'CollectionPage');
  ok(!!cp, `/tools/${cat}/ — no CollectionPage JSON-LD node`);
  if (cp) ok(cp.description === desc,
    `/tools/${cat}/ — CollectionPage JSON-LD description != <meta name="description">\n    ld:   ${JSON.stringify(cp.description)}\n    meta: ${JSON.stringify(desc)}`);
}

// ── [B] the 11 category mirrors in /tools/.md carry the SAME blurb ─────────────
const mdRes = await catchall.onRequest(ctxFor('/tools/.md'));
const md = await mdRes.text();
ok(mdRes.status === 200 && md.startsWith('# '), `/tools/.md — did not render (status ${mdRes.status})`);
for (const cat of CATS) {
  // locate this category's blurb, then read the paragraph that starts there
  const idx = md.indexOf(CAT_DESCRIPTIONS[cat].slice(0, 60));
  ok(idx > -1, `/tools/.md — the ${cat} blurb is missing or has drifted from libs/category-copy.js`);
  if (idx > -1) {
    const para = md.slice(idx).split('\n')[0].trim();
    ok(para === CAT_DESCRIPTIONS[cat].trim(),
      `/tools/.md — ${cat} blurb differs from the shared lib\n    md:   ${JSON.stringify(para.slice(0, 120))}\n    lib:  ${JSON.stringify(CAT_DESCRIPTIONS[cat].slice(0, 120))}`);
  }
}

// ── [B2] each category's OWN .md mirror ───────────────────────────────────────
// Its "Browse all N free online <noun> on DevTools Hub." header is a FOURTH copy of the suffix
// (the others are <head>, og/twitter, and the CollectionPage JSON-LD). It read "… free online
// code testing on DevTools Hub." while <head> was building a different one.
for (const cat of CATS) {
  const res = await catchall.onRequest(ctxFor(`/tools/${cat}/.md`));
  const body = await res.text();
  ok(res.status === 200 && body.startsWith('# '), `/tools/${cat}/.md — did not render (status ${res.status})`);
  const hdr = body.match(/Browse all (\d+) free online ([A-Za-z][A-Za-z ]*[A-Za-z]) on DevTools Hub\./);
  ok(!!hdr, `/tools/${cat}/.md — no "Browse all N free online <noun> on DevTools Hub." header`);
  if (hdr) {
    ok(hdr[2] === CAT_NOUNS[cat],
      `/tools/${cat}/.md — header suffix noun "${hdr[2]}" != CAT_NOUNS "${CAT_NOUNS[cat]}"`);
    ok(Number(hdr[1]) === catCount[cat],
      `/tools/${cat}/.md — header says ${hdr[1]} tools, manifest.txt has ${catCount[cat]}`);
  }
  ok(body.includes(CAT_DESCRIPTIONS[cat].trim()), `/tools/${cat}/.md — the blurb is missing`);
}

// ── [C] llms.txt's category line is a sentence-boundary cut of the same blurb ──
const llmsMod = await importFn('functions/llms.txt.js');
const llmsRes = await llmsMod.onRequest(ctxFor('/llms.txt'));
const llms = await llmsRes.text();
ok(llmsRes.status === 200 && llms.startsWith('# DevTools Hub'), `/llms.txt — did not render (status ${llmsRes.status})`);
for (const cat of CATS) {
  const line = (llms.split('\n').find(l => l.includes(`/tools/${cat}/.md)`)) || '').trim();
  ok(!!line, `/llms.txt — no "## Categories" line for ${cat}`);
  if (!line) continue;
  const blurb = line.split('): ')[1]?.replace(/ \[HTML\].*$/, '').trim() || '';
  ok(!/\.\.\.$|…$/.test(blurb), `/llms.txt — ${cat} line is a mid-word byte cut: ${JSON.stringify(blurb.slice(-40))}`);
  ok(!fragmentOf(blurb.endsWith('.') ? blurb : blurb + '.'),
    `/llms.txt — ${cat} line ends mid-sentence: ${JSON.stringify(blurb)}`);
  ok(blurb === CAT_DESCRIPTIONS[cat] || blurb.endsWith('.') === false || blurb.startsWith(CAT_DESCRIPTIONS[cat].slice(0, 40)),
    `/llms.txt — ${cat} blurb has drifted from libs/category-copy.js\n    llms: ${JSON.stringify(blurb.slice(0, 120))}\n    lib:  ${JSON.stringify(CAT_DESCRIPTIONS[cat].slice(0, 120))}`);
}

// ── report ────────────────────────────────────────────────────────────────────
console.log(`\ncategory descriptions: ${CATS.length} categories · checks: ${checks} · FAIL: ${failures.length}`);
failures.forEach(f => console.log(`  ✗ FAIL ${f}`));
if (failures.length === 0) {
  for (const cat of CATS) console.log(`  ✓ /tools/${cat}/ — ${rendered[cat] ? rendered[cat].desc.length : '?'} chars, no fragment`);
}
console.log('');
process.exit(failures.length === 0 ? 0 : 1);
