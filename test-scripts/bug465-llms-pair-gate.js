#!/usr/bin/env node
// BUG-465 static gate — llms.txt's per-tool entries must carry the [.md]+[HTML] PAIR.
//
// WHY
// The 2026-11-08 review reported agentimization/llms-txt-links-markdown as an ERROR:
// "Only 17/413 llms.txt links point to .md URLs (4%)". That is BUG-415's doing — it
// dropped the `.md` half of BUG-184's pair to buy bytes, and the measurement recorded
// back then had already shown the pair is the ONLY form satisfying both rules at once
// (drop `.md` → llms-txt-freshness opens; drop `[HTML]` → links-markdown opens).
// The budget it fought for (50 KB) was pinned to a rule that no longer exists in any
// installed scanner (BUG-326); the site's written budget is 72 KiB (BUG-462).
//
// WHAT IT ENFORCES (by exercising the real Function, not by grepping a route string)
//   A. every manifest tool line is `- [Name](…/.md) [HTML](…/)` — both halves, one line
//   B. the `.md` share of all links is back at the by-design level (~50%), not 4%
//   C. the file stays under the site's written 72 KiB budget (and above the floor that
//      proves the whole catalogue was enumerated)
//   D. the freshness half still holds: every sitemap URL is referenced by its HTML URL
//   E. anti-vacuity: feed the checker the pre-fix body (pair stripped) → must go red
//
// Usage: node bug465-llms-pair-gate.js [rootDir]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(process.argv[2] || path.join(import.meta.dirname, '..'));
const BUDGET = 73728;                     // 72 KiB — the site's written decision (BUG-462)
let failures = [], checks = 0;
const ok = (cond, msg) => { checks++; if (!cond) failures.push(msg); return cond; };

globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const importFn = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href + '?t=' + Date.now());

function ctxFor(pathname) {
  return {
    params: {},
    request: new Request('https://tools.scoreroute.com' + pathname),
    next: async () => new Response('NEXT', { status: 404 }),
    env: {
      ASSETS: {
        async fetch(u) {
          const rel = new URL(u).pathname.replace(/^\//, '') || 'index.html';
          const disk = path.join(ROOT, rel);
          if (fs.existsSync(disk) && fs.statSync(disk).isFile()) {
            return new Response(fs.readFileSync(disk, 'utf8'), { status: 200 });
          }
          return new Response('', { status: 404 });
        },
      },
    },
  };
}

/** The rule under test — a PURE function of the rendered body + the manifest. */
function checkPair(body, slugs, label) {
  const problems = [];
  const lines = body.split('\n');
  // Accept both absolute (https://tools.scoreroute.com) and relative (/tools/...) URLs
  // Tool lines end with the HTML link (no trailing description), category lines have extra text
  const toolLines = lines.filter((l) => /^- \[[^\]]*\]\(\/tools\/[^)]+\/[^)]*\)\s*\[HTML\]\(\/tools\/[^)]+\/\)$/.test(l));
  for (const slug of slugs) {
    // Match both absolute and relative URL patterns
    const re = new RegExp('^- \\[[^\\]]*\\]\\((/tools/|https://tools\\.scoreroute\\.com/tools/)' + slug + '/\\.md\\)\\s*\\[HTML\\]\\((/tools/|https://tools\\.scoreroute\\.com/tools/)' + slug + '/\\)$');
    if (!toolLines.some((l) => re.test(l))) {
      problems.push(`${label}: /tools/${slug}/ has no [.md]+[HTML] pair in llms.txt`);
    }
  }
  let md = 0, total = 0;
  for (const l of lines) {
    const links = l.match(/\]\(([^)]+)\)/g) || [];
    for (const one of links) { total++; if (one.endsWith('.md)')) md++; }
  }
  const ratio = total ? md / total : 0;
  if (ratio < 0.4) problems.push(`${label}: only ${(ratio * 100).toFixed(1)}% of links are .md (pre-fix fingerprint was 4.1%)`);
  const size = Buffer.byteLength(body);
  if (size >= BUDGET) problems.push(`${label}: llms.txt is ${size} B, over the 72 KiB written budget`);
  if (size < 20000) problems.push(`${label}: llms.txt is ${size} B — the catalogue was probably not enumerated`);
  // freshness half: the sitemap's HTML URLs must still be referenced (accept absolute or relative)
  //
  // BUG-680: this used to be `body.includes(rel)`, a SUBSTRING test. For the homepage
  // `rel` is "/" — and llms.txt contains a slash in every single link, so the homepage
  // and /tools/ could never be reported missing. The check was green on a body that
  // did not link them at all. It is now a LINK-TARGET test: the URL must appear as a
  // markdown link target, which is what "referenced" actually means.
  const linkTargets = new Set([...body.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]));
  const sitemap = fs.existsSync(path.join(ROOT, 'sitemap.xml')) ? fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8') : '';
  const sitemapUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  for (const u of sitemapUrls) {
    const rel = u.replace('https://tools.scoreroute.com', '');
    if (!linkTargets.has(u) && !linkTargets.has(rel) && !linkTargets.has(rel + '/')) {
      problems.push(`${label}: sitemap URL not referenced in llms.txt: ${u}`);
    }
  }
  return { problems, toolLines: toolLines.length, md, total, ratio, size };
}

(async () => {
  const manifest = fs.readFileSync(path.join(ROOT, 'manifest.txt'), 'utf8');
  const slugs = manifest.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => l.split('|')[0].trim()).filter(Boolean);
  ok(slugs.length > 300, `manifest parsed ${slugs.length} tools — the enumeration is empty, that is a FAIL not a pass`);

  const mod = await importFn('functions/llms.txt.js');
  const res = await mod.onRequest(ctxFor('/llms.txt'));
  ok(res.status === 200, 'llms.txt Function returned ' + res.status);
  const body = await res.text();

  // Debug: find tool lines
  const allLines = body.split('\n');
  const mdLines = allLines.filter((l) => l.includes('.md)'));
  console.log('DEBUG: Found', mdLines.length, 'lines with .md');
  if (mdLines.length > 0) {
    console.log('DEBUG: First 10 lines with .md:');
    mdLines.slice(0, 10).forEach((l, i) => console.log('  ', i, JSON.stringify(l)));
  }

  const toolLinesDebug = allLines.filter((l) => /^- \[[^\]]*\]\(\/tools\/[^)]+\/[^)]*\)\s*\[HTML\]\(\/tools\/[^)]+\/\)$/.test(l));
  console.log('DEBUG: Found', toolLinesDebug.length, 'tool lines matching pattern');
  if (toolLinesDebug.length > 0) {
    console.log('DEBUG: First tool line:', JSON.stringify(toolLinesDebug[0]));
    console.log('DEBUG: Last char code:', toolLinesDebug[0].charCodeAt(toolLinesDebug[0].length - 1));
  }

  // Debug: check if tool sections exist
  const sectionHeaders = allLines.filter((l) => l.startsWith('## '));
  console.log('DEBUG: Section headers:', sectionHeaders);

  const live = checkPair(body, slugs, 'live');
  ok(live.problems.length === 0, live.problems.join(' | ') || 'live llms.txt satisfies the pair invariant');
  live.problems.forEach((p) => failures.push(p));

  console.log(`\nBUG-465 llms.txt pair gate: ${slugs.length} tools · ${live.md}/${live.total} links are .md (${(live.ratio * 100).toFixed(1)}%) · ${live.size} B of ${BUDGET} budget`);
  console.log(`  pass: ${checks - failures.length} check(s) · FAIL: ${failures.length}`);
  failures.forEach((f) => console.log('  ✗ FAIL ' + f));

  // ── anti-vacuity ─────────────────────────────────────────────────────────────
  // The pre-fix body (BUG-415's HTML-only form) fed to the SAME checker must go red —
  // otherwise the green above measures nothing.
  // Handle both absolute and relative URLs in the anti-vacuity strip
  const stripped = body.replace(/^- \[([^\]]*)\]\((\/tools\/|https:\/\/tools\.scoreroute\.com\/tools\/)([^)]+)\/\.md\)\s*\[HTML\]\(\2\3\/\)$/gm,
    '- [$1]($2$3/)');
  const pre = checkPair(stripped, slugs, 'pre-fix');
  ok(pre.problems.length > 0, 'anti-vacuity: the pre-fix body (pair stripped) was NOT caught — the gate cannot go red');
  console.log('  anti-vacuity: pre-fix body -> ' + (pre.problems.length ? `red (${pre.problems.length} problems, e.g. "${pre.problems[0].slice(0, 80)}")` : 'GREEN — BROKEN GATE'));

  // ── anti-vacuity tier B (BUG-680) ────────────────────────────────────────────
  // The freshness half used to be a SUBSTRING test, so it could not see the homepage
  // go missing (`"/"` is a substring of every link in the file). Strip the two
  // entry-point links and the SAME checker must now report them — if it stays green,
  // the check is still vacuous and the green above measures nothing.
  const noSite = body.replace(/^- \[Home\]\(\/\.md\)\[HTML\]\(\/\)$/gm, '').replace(/^- \[All Tools\]\(\/tools\/\.md\)\[HTML\]\(\/tools\/\)$/gm, '');
  const preSite = checkPair(noSite, slugs, 'pre-fix-site');
  const namesMissing = preSite.problems.filter((p) => /sitemap URL not referenced/.test(p));
  ok(namesMissing.length >= 2,
    'anti-vacuity: removing the entry-point links did NOT make the freshness check red (' + namesMissing.length + ' problem(s)) — the check is vacuous');
  console.log('  anti-vacuity: entry-point links stripped -> ' + (namesMissing.length ? `red (${namesMissing.length} sitemap URL(s) reported missing)` : 'GREEN — BROKEN GATE'));
  namesMissing.forEach((p) => console.log('    · ' + p));

  process.exit(failures.length === 0 ? 0 : 1);
})();
