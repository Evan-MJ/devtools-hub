// Production test: the 11 category hubs' <h1> (BUG-618)
// Follows devtools-hub-docs/TOOL-TEST-REQUIREMENTS.md
//   tool analysis -> user scenario -> step-by-step -> findings -> fix result -> cleanup
//
// THE ISSUE (the site's own review bot, 2026-12-27, [CONTENT QUALITY SCORES]):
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
// The live headings said the keyword phrase TWICE:
//   "Code Formatters — 14 Free Online Code Formatters"
//   "Network Tools — 33 Free Online Network Tools"
//
// The two rules checked here are the same two the static gate
// (test-scripts/bug618-category-h1-gate.js) checks. They are restated rather than imported:
// that gate is an ES module that runs its own suite on import, and a production test must be
// able to run on its own. The rules are about the LIVE bytes, not about the lib, so they hold
// whatever the lib says.
//
// Usage:
//   BASE_URL=https://tools.scoreroute.com node test-scripts/bug618-category-h1-prod-test.js
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'https://tools.scoreroute.com').replace(/\/$/, '');
const CATS = ['formatters', 'calculators', 'generators', 'converters', 'media', 'network',
  'code-testing', 'pdf-tools', 'life', 'finance', 'ai-language'];

let pass = 0, fail = 0;
const step = (n, name, ok, detail) => {
  if (ok) { pass++; console.log('  ok   [' + n + '] ' + name); }
  else { fail++; console.log('  FAIL [' + n + '] ' + name + (detail ? '  -> ' + detail : '')); }
};

// ── the rules (pure functions over the live strings) ─────────────────────────
const CHROME = new Set(['free', 'online', 'tools', 'devtools', 'hub', 'the', 'and', 'a', 'an',
  'of', 'for', 'with', 'to', 'in', 'on', 'by']);
const wordsOf = (s) => String(s).toLowerCase().match(/[a-z0-9+#]+/g) || [];
const contentWords = (s) => wordsOf(s).filter((w) => !CHROME.has(w) && !/^\d+$/.test(w));

/** Rule 1: no word of the category's own name may appear twice in its <h1>. */
function repeatsKeyword(h1, label) {
  const h1w = wordsOf(h1);
  return [...new Set(contentWords(label))].filter((w) => h1w.filter((x) => x === w).length > 1);
}

/** Rule 2: the <h1> and the <title> must not say the same words twice over. */
function sharedWords(h1, title, label) {
  const labelWords = [...new Set(contentWords(label))];
  const titleWords = new Set(contentWords(title));
  return [...new Set(contentWords(h1))].filter((w) => !labelWords.includes(w) && titleWords.has(w));
}

// 1. TOOL ANALYSIS
// surface : the 11 category hubs — the pages that list one category's tools
// input   : a URL per category (no form input; the heading is the subject)
// entry   : <h1> on each hub
// output  : the rendered heading + its .md mirror
// formats : n/a (text)

// 2. USER SCENARIO
// a searcher lands on /tools/, clicks a category, and reads the heading; an agent reads the
// .md mirror and must get the same heading.
(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1400, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

  try {
    // STEP A: the live catalogue — one request gives every category's real count.
    console.log('\n[A] the live catalogue');
    await page.goto(BASE + '/?cb=' + Date.now(), { waitUntil: 'networkidle', timeout: 60000 });
    const cat = await page.evaluate(async () => {
      const r = await fetch('/api/tools');
      const j = await r.json();
      const by = {};
      for (const t of j.tools) by[t.category] = (by[t.category] || 0) + 1;
      return { total: j.tools.length, by };
    });
    console.log('       ' + cat.total + ' tools in ' + Object.keys(cat.by).length + ' categories');
    step('A', 'the catalogue answers', cat.total > 0, String(cat.total));

    // STEP B: every category hub's heading — THE REPORTED DEFECT.
    console.log('\n[B] the 11 category hubs (the reported defect)');
    const seen = {};
    for (const c of CATS) {
      const url = BASE + '/tools/' + c + '/?cb=' + Date.now();
      const resp = await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
      const head = await page.evaluate(() => ({
        title: document.title,
        h1s: Array.from(document.querySelectorAll('h1')).map(h => (h.innerText || '').trim()),
        canonical: (document.querySelector('link[rel="canonical"]') || {}).href || '',
        ogTitle: (document.querySelector('meta[property="og:title"]') || {}).content || '',
      }));
      const h1 = head.h1s[0] || '';
      const label = head.title.split(':')[0].trim();
      seen[c] = { h1, title: head.title };

      step('B', '/' + c + '/ answers 200', resp.status() === 200, resp.status());
      step('B', '/' + c + '/ has exactly one H1', head.h1s.length === 1, JSON.stringify(head.h1s));
      step('B', '/' + c + '/ — the heading does NOT repeat the category keyword',
        repeatsKeyword(h1, label).length === 0,
        h1 + '  (repeated: ' + repeatsKeyword(h1, label).join(', ') + ')');
      step('B', '/' + c + '/ — the heading does not repeat the <title>\'s words',
        sharedWords(h1, head.title, label).length === 0,
        h1 + '  vs  ' + head.title + '  (shared: ' + sharedWords(h1, head.title, label).join(', ') + ')');
      const n = (h1.match(/\b(\d+)\b/) || [])[1];
      step('B', '/' + c + '/ — the heading carries the live count (' + n + ' vs ' + cat.by[c] + ')',
        String(n) === String(cat.by[c]), n + ' vs ' + cat.by[c]);
      // The category hubs' og:title is the title minus the "| DevTools Hub" suffix (the brand is
      // in the page, not in every shared link) — that is the site's convention, not a defect.
      step('B', '/' + c + '/ — og:title is the title (minus the brand suffix)',
        head.ogTitle === head.title || head.title === head.ogTitle + ' | DevTools Hub',
        head.ogTitle + '  vs  ' + head.title);
      console.log('       ' + c + ': "' + h1 + '"');
    }

    // STEP C: the .md mirror — an agent must read the same heading.
    console.log('\n[C] the .md mirrors');
    for (const c of CATS) {
      const md = await page.evaluate(async (u) => (await fetch(u)).text(), '/tools/' + c + '/.md?cb=' + Date.now());
      const mdH1 = (md.match(/^#\s+(.+)$/m) || [])[1] || '';
      step('C', '/' + c + '/.md — the mirror\'s heading is the page\'s heading',
        mdH1 === seen[c].h1, JSON.stringify(mdH1) + ' vs ' + JSON.stringify(seen[c].h1));
    }

    // STEP D: a real user walks from the index into a category and reads the heading.
    console.log('\n[D] a real user clicks through');
    await page.goto(BASE + '/tools/?cb=' + Date.now(), { waitUntil: 'networkidle', timeout: 60000 });
    await page.locator('.category-grid .category-card, a[href="/tools/formatters/"]').first().click();
    await page.waitForLoadState('domcontentloaded');
    step('D', 'the category page opens', /\/tools\/[a-z-]+\//.test(page.url()), page.url());
    const userH1 = await page.locator('h1').first().innerText();
    step('D', 'the heading it shows is the one that was checked',
      userH1.trim() === (seen[/\/tools\/([a-z-]+)\//.exec(page.url())[1]] || {}).h1,
      JSON.stringify(userH1.trim()));

    // STEP E: mobile.
    console.log('\n[E] mobile');
    const m = await ctx.newPage();
    await m.setViewportSize({ width: 375, height: 720 });
    for (const c of ['formatters', 'network', 'ai-language']) {
      await m.goto(BASE + '/tools/' + c + '/?cb=' + Date.now(), { waitUntil: 'networkidle', timeout: 60000 });
      const ov = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      step('E', '/' + c + '/ has no horizontal overflow at 375px (' + ov + 'px)', ov <= 1, ov);
    }
    await m.close();

    // STEP F: runtime health.
    console.log('\n[F] runtime health');
    step('F', 'zero uncaught page errors', errs.length === 0, errs.join(' | '));

  } finally {
    // cleanup (required by PLAYWRIGHT-USAGE.md)
    for (const c of browser.contexts()) { for (const p of c.pages()) await p.close(); await c.close(); }
    await browser.close();
  }

  console.log('\n========================================');
  console.log('  ' + pass + ' passed, ' + fail + ' failed');
  console.log('========================================');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR:', e); process.exit(2); });
