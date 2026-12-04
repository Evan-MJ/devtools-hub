// BUG-623 gate: the homepage must advertise its markdown mirror.
//
// The defect: BUG-581 added `<link rel="alternate" type="text/markdown">` to every URL of
// the site and closed `agentimization/markdown-url-support` at 100% — but the injection it
// used lives in patchToolHtml() (functions/tools/[[catchall]].js), a DIFFERENT Function from
// the one that builds the homepage (functions/index.js). The homepage was never covered, so
// it was the only URL of the 427 in sitemap.xml without the link, and the review bot kept
// reporting 9/10 (90%) long after the fix was declared done.
//
// The invariant, stated so it holds for every surface and not only the homepage:
//   a page that publishes a canonical URL also publishes its markdown mirror,
//   either in its static file or in the Function that renders it.
//
// Tier A — the shipped source: render the real homepage, check the link and the mirror.
// Tier B — anti-vacuity: strip the fix, the same checks MUST go red.
// Tier C — the class: every page surface carries the link, and every href is a real
//          absolute site URL ending in .md.
import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync, existsSync } from 'node:fs';
import { globSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.join(import.meta.dirname, '..'));
const SRC = readFileSync(ROOT + '/functions/index.js', 'utf8');
const FALLBACK = readFileSync(ROOT + '/index.html', 'utf8');
const manifest = readFileSync(ROOT + '/manifest.txt', 'utf8');

globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };

const ALT_RE = /<link rel="alternate" type="text\/markdown" href="([^"]+)">/g;
const alts = (html) => [...html.matchAll(ALT_RE)].map((m) => m[1]);

async function render(source) {
  // Temp dir mirrors the project so the module's ../libs/ imports resolve (BUG-351 family:
  // a gate that imports a real module without libs/ dies before it can measure anything).
  const tmpDir = '/var/tmp/opencode/bug623-probe-' + Math.random().toString(36).slice(2);
  mkdirSync(tmpDir + '/functions', { recursive: true });
  mkdirSync(tmpDir + '/libs', { recursive: true });
  cpSync(ROOT + '/libs', tmpDir + '/libs', { recursive: true });
  writeFileSync(tmpDir + '/functions/index-probe.mjs', source);
  try {
    const m = await import(tmpDir + '/functions/index-probe.mjs?v=' + Math.random());
    const r = await m.onRequest({
      request: new Request('https://tools.scoreroute.com/'),
      env: { ASSETS: { fetch: async () => new Response(manifest) } }
    });
    return await r.text();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

let fails = 0;
const assert = (name, cond, detail) => {
  console.log((cond ? '  PASS ' : '  FAIL ') + name + (detail ? ' — ' + detail : ''));
  if (!cond) fails++;
};

const HOME_ALT = 'https://tools.scoreroute.com/.md';

// ---- Tier A: the shipped source ----
console.log('TIER A — shipped functions/index.js');
const html = await render(SRC);
assert('homepage renders', html.startsWith('<!DOCTYPE html>'));
const homeAlts = alts(html);
assert('homepage publishes exactly 1 markdown alternate', homeAlts.length === 1, homeAlts.join(' | ') || 'none');
assert('homepage alternate points at the canonical + .md', homeAlts[0] === HOME_ALT, homeAlts[0] || 'none');
assert('homepage canonical is still published', html.includes('<link rel="canonical" href="https://tools.scoreroute.com/">'));

const fbAlts = alts(FALLBACK);
assert('static fallback homepage publishes exactly 1 markdown alternate', fbAlts.length === 1, fbAlts.join(' | ') || 'none');
assert('static fallback alternate points at /.md', fbAlts[0] === HOME_ALT, fbAlts[0] || 'none');

// The advertised URL must be real: /.md is served by functions/[file].js, which builds the
// body with the same builder the homepage uses (one document, three URL forms — BUG-353).
const fileFn = readFileSync(ROOT + '/functions/[file].js', 'utf8');
assert('/.md is served by functions/[file].js', fileFn.includes("file !== '.md'"));
assert('/.md body comes from the homepage builder', fileFn.includes('buildHomepageMarkdown') && fileFn.includes("from './index.js'"));

// ---- Tier B: anti-vacuity, strip the fix ----
console.log('TIER B — anti-vacuity (fix stripped, the same checks MUST go red)');
const stripped = SRC.replace(/^\s*'<link rel="alternate" type="text\/markdown" href="https:\/\/tools\.scoreroute\.com\/\.md">' \+ nl \+\n/m, '');
assert('strip changed functions/index.js', stripped !== SRC);
const strippedHtml = await render(stripped);
assert('STRIPPED: homepage publishes 0 markdown alternate', alts(strippedHtml).length === 0, alts(strippedHtml).join(' | '));
const strippedFb = FALLBACK.replace(/^\s*<link rel="alternate" type="text\/markdown" href="https:\/\/tools\.scoreroute\.com\/\.md">\n/m, '');
assert('strip changed index.html', strippedFb !== FALLBACK);
assert('STRIPPED: static fallback publishes 0 markdown alternate', alts(strippedFb).length === 0, alts(strippedFb).join(' | '));

// ---- Tier C: the class, not the instance ----
console.log('TIER C — every page surface carries the link');
// Each surface = a static file that publishes a canonical URL + the Function that renders
// it. The link may live in either one; what may not happen is neither carrying it.
const SURFACES = [
  { file: 'index.html', fn: 'functions/index.js' },
  { file: 'about/index.html', fn: 'functions/about/[path].js' },
  { file: 'privacy/index.html', fn: 'functions/privacy/[path].js' },
  { file: 'contact/index.html', fn: 'functions/contact/[path].js' },
  { file: 'subprocessors/index.html', fn: 'functions/subprocessors/[path].js' },
  { file: 'whats-new/index.html', fn: 'functions/whats-new.js' },
  { file: 'tools/feedback/index.html', fn: 'functions/tools/[[catchall]].js' }
];
for (const s of SURFACES) {
  const fileSrc = existsSync(path.join(ROOT, s.file)) ? readFileSync(path.join(ROOT, s.file), 'utf8') : '';
  const fnSrc = existsSync(path.join(ROOT, s.fn)) ? readFileSync(path.join(ROOT, s.fn), 'utf8') : '';
  const inFile = alts(fileSrc).length > 0;
  const inFn = fnSrc.includes('rel="alternate"');
  assert(`${s.file}: markdown alternate present (file or ${s.fn})`, inFile || inFn,
    inFile ? 'static file' : inFn ? 'Function' : 'MISSING');
}

// Every alternate href in a STATIC page must be an absolute site URL ending in .md — a
// relative or malformed href advertises a mirror an agent cannot fetch. (Function-rendered
// pages build the href from the canonical at runtime, so they are checked by rendering
// them — Tier A — and against the live bytes in the production test, not by reading source.)
const hrefs = [];
for (const f of globSync(ROOT + '/**/*.html', { nodir: true })) {
  if (f.includes('/dist/') || f.includes('/node_modules/')) continue;
  for (const h of alts(readFileSync(f, 'utf8'))) hrefs.push({ file: f.replace(ROOT + '/', ''), h });
}
const badHref = hrefs.filter(({ h }) => !/^https:\/\/tools\.scoreroute\.com\/[^"]*\.md$/.test(h));
assert(`every static markdown alternate href is an absolute site URL ending in .md (${hrefs.length} links)`, badHref.length === 0,
  badHref.slice(0, 3).map((x) => x.file + ': ' + x.h).join(' | '));

console.log(fails ? `\n${fails} FAIL` : '\nALL PASS');
process.exit(fails ? 1 : 0);
