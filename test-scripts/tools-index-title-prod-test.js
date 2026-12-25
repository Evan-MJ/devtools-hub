// Production test: https://tools.scoreroute.com/tools/
// Follows devtools-hub-docs/TOOL-TEST-REQUIREMENTS.md
//   tool analysis -> user scenario -> step-by-step -> findings -> fix result -> cleanup
//
// THE ISSUE (from the site's own review bot, filed on 2026-12-22, 12-23 and 12-24):
//   [WARNINGS] core/title-length
//     "Problem: Title too long: 71 chars  Found on: /tools/
//      Suggested fix: Adjust title length to 30-60 characters."
//   [SMART FIX SUGGESTIONS] /tools/ -> "Shorten the /tools/ title tag to under 60 characters"
//   [CONTENT QUALITY SCORES] /tools/ 82/100 -> "Title is 71 chars, exceeding the ~60-char SERP
//      display limit and risks truncation"
// /tools/ is the site's #2 page. Its <title> was
//   "Free Online Developer Tools - 440 Tools in 11 Categories | DevTools Hub"   (71 chars)
// The site's own auditor (libs/seo-audit.js, TITLE_MAX = 60) flags it as `title-long`, and its
// own gate (test-scripts/seo-audit-logic-test.mjs) proves a 70-char title is flagged while a
// 60-char one is not.
//
// Usage:
//   BASE_URL=https://tools.scoreroute.com node test-scripts/tools-index-title-seo-test.js
//   (playwright is resolved from PLAYWRIGHT_NODE_PATH when it is not installed here)
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'https://tools.scoreroute.com').replace(/\/$/, '');
const URL_ = BASE + '/tools/?cb=' + Date.now();
const SEO_AUDIT = require('../libs/seo-audit.js');

let pass = 0, fail = 0;
const step = (n, name, ok, detail) => {
  if (ok) { pass++; console.log('  ok   [' + n + '] ' + name); }
  else { fail++; console.log('  FAIL [' + n + '] ' + name + (detail ? '  -> ' + detail : '')); }
};

// 1. TOOL ANALYSIS
// function : the site index - every tool, by category and by name
// input    : a search string (client-side filter over the rendered grid)
// entry    : #cat-tool-search, the category grid, the tool cards
// output   : the tool grid, the pagination, the category cards
// formats  : n/a (links)

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1400, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  const reqFail = [];
  page.on('requestfailed', r => reqFail.push(r.url() + ' :: ' + (r.failure() || {}).errorText));

  try {
    // STEP A: the page loads and the head is what a searcher sees
    console.log('\n[A] load the index page');
    const resp = await page.goto(URL_, { waitUntil: 'networkidle', timeout: 60000 });
    step('A', 'HTTP 200', resp.status() === 200, resp.status());
    const head = await page.evaluate(() => ({
      title: document.title,
      desc: (document.querySelector('meta[name="description"]') || {}).content || '',
      canonical: (document.querySelector('link[rel="canonical"]') || {}).href || '',
      ogTitle: (document.querySelector('meta[property="og:title"]') || {}).content || '',
      twTitle: (document.querySelector('meta[name="twitter:title"]') || {}).content || '',
      h1s: Array.from(document.querySelectorAll('h1')).map(h => h.innerText.trim()),
      h1: (document.querySelector('h1') || {}).innerText ? document.querySelector('h1').innerText.trim() : '',
      ld: Array.from(document.querySelectorAll('script[type="application/ld+json"]')).map(s => { try { return JSON.parse(s.textContent); } catch (e) { return null; } })
    }));
    console.log('       title: "' + head.title + '" (' + head.title.length + ' chars)');
    step('A', 'exactly one H1', head.h1s.length === 1, JSON.stringify(head.h1s));
    step('A', 'a title is published', head.title.length > 0, head.title);
    step('A', 'the canonical URL is the index URL', head.canonical === BASE + '/tools/', head.canonical);
    step('A', 'a meta description is published', head.desc.length >= 70 && head.desc.length <= 160, head.desc.length + ' chars');

    // STEP B: the SERP title - THE REPORTED DEFECT
    console.log('\n[B] the SERP title (30-60 chars, the site\'s own rule)');
    step('B', 'the title is at most 60 characters (was 71)', head.title.length <= 60, head.title.length + ' chars: ' + head.title);
    step('B', 'the title is at least 30 characters', head.title.length >= 30, head.title.length);
    step('B', 'the title carries "Free"', /\bFree\b/.test(head.title), head.title);
    step('B', 'the title contains the page\'s own H1 (BUG-557 rule)', head.title.toLowerCase().includes(head.h1.toLowerCase()), head.title + '  vs  ' + head.h1);
    step('B', 'og:title is the title', head.ogTitle === head.title, head.ogTitle);
    step('B', 'twitter:title is the title', head.twTitle === head.title, head.twTitle);
    const ld = head.ld.find(x => x && (x['@type'] === 'CollectionPage' || (x['@graph'] || []).some(n => n['@type'] === 'CollectionPage')));
    step('B', 'the JSON-LD name mirrors the H1', !!(ld && ld.name === head.h1), ld && ld.name);

    // STEP C: the count in the title is the real count
    console.log('\n[C] the tool count in the title is the real count');
    const apiCount = await page.evaluate(async () => {
      const r = await fetch('/api/tools');
      const j = await r.json();
      return j.tools.length;
    });
    const shown = (head.title.match(/\b(\d{2,4})\b/) || [])[1];
    step('C', 'the count in the title is the live catalogue count (' + shown + ' vs ' + apiCount + ')', String(shown) === String(apiCount), shown + ' vs ' + apiCount);
    const pageInfo = await page.locator('.page-info').innerText().catch(() => '');
    step('C', 'the page footer agrees on the count', pageInfo.indexOf(String(apiCount) + ' tools') >= 0, pageInfo);

    // STEP D: the site's own SEO auditor on the live bytes - the report's own instrument
    console.log('\n[D] the site\'s own SEO audit (libs/seo-audit.js) on the live page');
    const html = await page.content();
    const robots = await page.evaluate(async () => (await fetch('/robots.txt')).text());
    const audit = SEO_AUDIT.auditPage({
      url: URL_, finalUrl: BASE + '/tools/', domain: 'tools.scoreroute.com', status: 200, redirectStatus: null,
      contentType: (resp.headers()['content-type'] || 'text/html'), xRobotsTag: null, html, bytes: html.length,
      elapsedMs: 100, robotsTxt: robots, robotsStatus: 200
    });
    const ids = audit.findings.map(f => f.id);
    console.log('       findings: ' + (ids.join(', ') || 'none'));
    step('D', 'the auditor does NOT report title-long (the reported defect)', !ids.includes('title-long'),
      (audit.findings.find(f => f.id === 'title-long') || {}).message || '');
    step('D', 'the auditor reports no error', !audit.findings.some(f => f.level === 'error'),
      audit.findings.filter(f => f.level === 'error').map(f => f.id).join(', '));
    step('D', 'the auditor reports no title-short', !ids.includes('title-short'), '');

    // STEP E: the markdown mirror carries the same heading
    console.log('\n[E] the .md mirror');
    const md = await page.evaluate(async () => (await fetch('/tools/.md')).text());
    const mdH1 = (md.match(/^#\s+(.+)$/m) || [])[1];
    step('E', 'the mirror\'s heading is the page\'s H1', mdH1 === head.h1, JSON.stringify(mdH1) + ' vs ' + JSON.stringify(head.h1));

    // STEP F: a real user searches for a tool
    console.log('\n[F] a user searches for a tool');
    const cards = page.locator('.all-tools-section .tool-card');
    const before = await cards.count();
    await page.fill('#cat-tool-search', 'json');
    // The filter reports the catalogue-wide matches ("Showing N of 440 tools") and lists them in
    // the dropdown; the cards it renders land in the first .tools-grid on the page.
    await page.waitForFunction(() => /Showing \d+ of 440 tools/.test(document.getElementById('cat-search-count').textContent || ''), { timeout: 15000 }).catch(() => {});
    const countTxt = await page.innerText('#cat-search-count');
    const hits = (countTxt.match(/Showing (\d+) of/) || [])[1];
    const options = await page.locator('#search-results [role="option"]').count();
    step('F', 'the grid renders a page of tool cards', before > 0, before);
    step('F', 'typing "json" reports the catalogue-wide matches (' + countTxt + ')', Number(hits) > 0, countTxt);
    step('F', 'the dropdown lists every match (' + options + ')', Number(hits) === options, options + ' vs ' + hits);
    // a real user picks the first suggestion with Enter
    await page.locator('#cat-tool-search').press('Enter');
    await page.waitForLoadState('domcontentloaded');
    step('F', 'Enter opens the first match (' + page.url().replace(BASE, '') + ')', page.url().indexOf('/tools/') > 0 && !page.url().endsWith('/tools/'), page.url());
    await page.click('#cat-clear-search-btn');
    await page.waitForTimeout(400);
    const restored = await page.evaluate(() => Array.from(document.querySelectorAll('.all-tools-section .tool-card')).filter(c => c.offsetParent !== null).length);
    step('F', 'Clear restores the whole page', restored === before, restored + '/' + before);

    // STEP G: a real user follows a category card
    console.log('\n[G] a user opens a category');
    await page.goto(URL_, { waitUntil: 'networkidle', timeout: 60000 });
    await page.locator('.category-grid .category-card').first().click();
    await page.waitForLoadState('domcontentloaded');
    step('G', 'the category page loads', page.url().indexOf('/tools/') > 0 && !page.url().endsWith('/tools/'), page.url());
    step('G', 'the category page has one H1', (await page.locator('h1').count()) === 1);

    // STEP H: mobile - the index has to be usable on a phone
    console.log('\n[H] mobile');
    const m = await ctx.newPage();
    await m.setViewportSize({ width: 375, height: 720 });
    await m.goto(URL_, { waitUntil: 'networkidle', timeout: 60000 });
    const ov = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    step('H', 'no horizontal overflow at 375px (' + ov + 'px)', ov <= 1, ov);
    const mTitle = await m.title();
    step('H', 'the mobile page publishes the same title', mTitle === head.title, mTitle);
    await m.close();

    // STEP I: runtime health
    console.log('\n[I] runtime health');
    step('I', 'zero uncaught page errors', errs.length === 0, errs.join(' | '));
    const realFails = reqFail.filter(u => !/cloudflareinsights|beacon|google-analytics/.test(u));
    step('I', 'zero failed subresources (excluding analytics)', realFails.length === 0, realFails.join(' | '));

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
