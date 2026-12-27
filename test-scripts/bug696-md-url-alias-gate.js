// BUG-696 gate: `{path}.md` must serve the same markdown mirror as `{path}/.md`.
//
// The defect: every TOOL page answered both URL forms (/tools/x.md and
// /tools/x/.md — the catchall strips the suffix either way), but the six
// root-level directory pages answered only the slashed form. Measured over all
// 459 sitemap URLs on 2026-12-26, /about.md, /privacy.md, /contact.md,
// /subprocessors.md, /whats-new.md and /tools.md answered HTTP 404 with an HTML
// error page, while their /.md siblings answered 200 text/markdown. An agent
// that normalises a URL — drops the trailing slash, appends .md — got a 404.
// That is the concrete root cause behind `agentimization/markdown-url-support`
// ("9/10 sampled pages support .md URLs"), which had been logged as "1 page
// unidentified" because only the slashed form had ever been probed.
//
// The invariant, stated so it holds for every surface and not only these six:
//   a page that publishes a canonical URL also publishes its markdown mirror
//   under BOTH URL forms an agent may ask for.
//
// Tier A — the shipped source: run the real serveAliasedMarkdown() against a
//           stubbed origin and measure what it answers.
// Tier B — anti-vacuity: strip the fix, the same checks MUST go red.
// Tier C — the class: every root-level page of sitemap.xml is covered by the
//           alias table, and the alias table names no page that does not exist.
// Tier D — the wiring: the middleware actually calls it.
import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.join(import.meta.dirname, '..'));
const PAGE_MD = readFileSync(ROOT + '/libs/page-md.js', 'utf8');
const MIDDLEWARE = readFileSync(ROOT + '/functions/_middleware.js', 'utf8');
const SITEMAP = readFileSync(ROOT + '/sitemap.xml', 'utf8');

// The six root-level directory pages. Kept in the gate as the CONTRACT; Tier C
// checks the shipped table against the sitemap, so a new root page fails here.
const ROOT_PAGES = ['about', 'privacy', 'contact', 'subprocessors', 'whats-new', 'tools'];

globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };

let fails = 0;
const assert = (name, cond, detail) => {
  console.log((cond ? '  PASS ' : '  FAIL ') + name + (detail ? ' — ' + detail : ''));
  if (!cond) fails++;
};

// Load a copy of libs/page-md.js (with libs/ next to it, so its own relative
// imports resolve) and hand back its serveAliasedMarkdown.
async function loadModule(source) {
  const tmpDir = '/var/tmp/opencode/bug696-probe-' + Math.random().toString(36).slice(2);
  mkdirSync(tmpDir + '/libs', { recursive: true });
  cpSync(ROOT + '/libs', tmpDir + '/libs', { recursive: true });
  writeFileSync(tmpDir + '/libs/page-md.js', source);
  try {
    const m = await import(tmpDir + '/libs/page-md.js?v=' + Math.random());
    return m;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

// The stubbed origin: every mirror answers 200 text/markdown with the page's
// own name, and every call is recorded so the test can see WHICH url was read.
function stubOrigin(calls) {
  globalThis.fetch = async (url, opts) => {
    const u = typeof url === 'string' ? url : url.href;
    calls.push({ url: u, method: (opts && opts.method) || 'GET' });
    if (!/\.md$/.test(u)) return new Response('not found', { status: 404 });
    const headers = { 'Content-Type': 'text/markdown; charset=utf-8' };
    // A real HEAD answer carries the headers and no body.
    if ((opts && opts.method) === 'HEAD') return new Response(null, { status: 200, headers });
    return new Response('# Mirror of ' + u + '\n', { status: 200, headers });
  };
}

const req = (path, method) => new Request('https://tools.scoreroute.com' + path, { method: method || 'GET' });
const ctx = (path, method) => ({ request: req(path, method), env: {}, params: {}, next: async () => new Response('next', { status: 404 }) });

// ---- Tier A: the shipped source ----
console.log('TIER A — shipped libs/page-md.js');
const mod = await loadModule(PAGE_MD);
assert('libs/page-md.js exports serveAliasedMarkdown', typeof mod.serveAliasedMarkdown === 'function');

for (const page of ROOT_PAGES) {
  const calls = [];
  stubOrigin(calls);
  const res = await mod.serveAliasedMarkdown(ctx('/' + page + '.md'));
  const ok = res && res.status === 200 && (res.headers.get('Content-Type') || '').includes('text/markdown');
  assert(`/${page}.md answers 200 text/markdown`, !!ok,
    res ? res.status + ' ' + res.headers.get('Content-Type') : 'no response');
  const body = res ? await res.text() : '';
  assert(`/${page}.md serves the canonical mirror of /${page}/.md`, body.includes('/' + page + '/.md'),
    calls.map((c) => c.method + ' ' + c.url).join(' | ') || 'no origin call');
  assert(`/${page}.md did NOT build its own copy (one origin read)`, calls.length === 1, calls.length + ' origin calls');
}

// A page that is not in the table must NOT be answered by the alias.
const calls2 = [];
stubOrigin(calls2);
assert('/nope.md is not answered by the alias', (await mod.serveAliasedMarkdown(ctx('/nope.md'))) === null);
assert('/tools/json-diff.md is not answered by the alias', (await mod.serveAliasedMarkdown(ctx('/tools/json-diff.md'))) === null);
assert('/about/feed.md is not answered by the alias', (await mod.serveAliasedMarkdown(ctx('/about/feed.md'))) === null);
assert('/about.md.asc is not answered by the alias', (await mod.serveAliasedMarkdown(ctx('/about.md.asc'))) === null);
assert('no origin call for a URL outside the table', calls2.length === 0, calls2.length + ' origin calls');

// HEAD: 200, no body, and never answered from the GET cache.
const calls3 = [];
stubOrigin(calls3);
const head = await mod.serveAliasedMarkdown(ctx('/about.md', 'HEAD'));
assert('HEAD /about.md answers 200', head && head.status === 200, head ? String(head.status) : 'no response');
const headBody = head ? await head.text() : 'x';
assert('HEAD /about.md has no body', headBody === '', JSON.stringify(headBody.slice(0, 40)));
assert('HEAD /about.md used a HEAD origin call', calls3.length === 1 && calls3[0].method === 'HEAD',
  calls3.map((c) => c.method).join('|'));

// A failing origin must fall through, not answer with an error page.
globalThis.fetch = async () => { throw new Error('origin down'); };
assert('a dead origin falls through instead of answering', (await mod.serveAliasedMarkdown(ctx('/about.md'))) === null);

// ---- Tier B: anti-vacuity, strip the fix ----
console.log('TIER B — anti-vacuity (fix stripped, the same checks MUST go red)');
const stripped = PAGE_MD.replace(
  "const ALIAS_MIRROR_PAGES = ['about', 'privacy', 'contact', 'subprocessors', 'whats-new', 'tools'];",
  'const ALIAS_MIRROR_PAGES = [];');
assert('strip changed libs/page-md.js', stripped !== PAGE_MD);
const strippedMod = await loadModule(stripped);
stubOrigin([]);
const strippedRes = await strippedMod.serveAliasedMarkdown(ctx('/about.md'));
assert('STRIPPED: /about.md is no longer answered', strippedRes === null, strippedRes ? 'still answered' : 'null (expected)');

const noExport = PAGE_MD.replace(/export async function serveAliasedMarkdown/, 'async function serveAliasedMarkdown');
assert('strip changed the export', noExport !== PAGE_MD);
const noExportMod = await loadModule(noExport);
assert('STRIPPED: the module no longer exports the alias', typeof noExportMod.serveAliasedMarkdown !== 'function',
  typeof noExportMod.serveAliasedMarkdown);

// ---- Tier C: the class, not the instance ----
console.log('TIER C — every root-level page of the sitemap is covered');
const sitemapRootPages = [...SITEMAP.matchAll(/<loc>https:\/\/tools\.scoreroute\.com\/([a-z-]+)\/<\/loc>/g)]
  .map((m) => m[1])
  .filter((v, i, a) => a.indexOf(v) === i)
  .sort();
assert('the sitemap has root-level directory pages to check', sitemapRootPages.length >= 6, sitemapRootPages.join(', '));
const table = (PAGE_MD.match(/const ALIAS_MIRROR_PAGES = \[([^\]]*)\]/) || [, ''])[1]
  .split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
assert('the shipped alias table lists every root-level page of the sitemap',
  sitemapRootPages.every((p) => table.includes(p)),
  'table=' + table.join(',') + ' sitemap=' + sitemapRootPages.join(','));
assert('the alias table names no page that is not in the sitemap',
  table.every((p) => sitemapRootPages.includes(p)),
  'table=' + table.join(','));

// The canonical mirror each alias points at has to be real: a static file for
// the static pages, a Function for the two Function-rendered ones.
for (const page of ROOT_PAGES) {
  const staticFile = existsSync(path.join(ROOT, page, 'index.html'));
  const fn = [path.join(ROOT, 'functions', page, '[path].js'), path.join(ROOT, 'functions', page + '.js')]
    .find((f) => existsSync(f));
  assert(`/${page}/.md has a real source (static file or Function)`, staticFile || !!fn,
    staticFile ? page + '/index.html' : fn ? fn.replace(ROOT + '/', '') : 'MISSING');
}

// ---- Tier D: the wiring ----
console.log('TIER D — the middleware calls it');
assert('functions/_middleware.js imports serveAliasedMarkdown', /import \{[^}]*serveAliasedMarkdown[^}]*\} from '\.\.\/libs\/page-md\.js'/.test(MIDDLEWARE));
assert('functions/_middleware.js calls serveAliasedMarkdown', MIDDLEWARE.includes('serveAliasedMarkdown(context)'));
assert('the alias runs BEFORE context.next()', /serveAliasedMarkdown\(context\)\)\s*\|\|\s*\(await context\.next\(\)\)/.test(MIDDLEWARE));

console.log(fails ? `\n${fails} FAIL` : '\nALL PASS');
process.exit(fails ? 1 : 0);
