#!/usr/bin/env node
/**
 * BUG-626 — the two tool pages that were alive but dead.
 *
 * WHAT HAPPENED
 *   /tools/og-meta-generator/   the page never had a tool script at all (the "Generate Tags"
 *                               button did nothing), and its own <form id="ogForm"> was never
 *                               closed, so the HTML parser dropped the injected comment form and
 *                               the injected comments script died with
 *                               "Cannot read properties of null (reading 'addEventListener')".
 *   /tools/batch-ai-humanizer/  its script asked for #multi-run, an element the page never had,
 *                               so the whole script died at load time and every button was dead;
 *                               its Clear and Copy Results buttons also called two functions
 *                               (clearInput / copyResults) that never existed -> ReferenceError.
 *
 * WHAT THIS CHECKS
 *   [A] every tool page answers 200 and loads with ZERO page errors / console errors
 *       (a site-wide sweep — the oracle that found the two pages above)
 *   [B] /tools/og-meta-generator/  real user flow: type title + description + image URL,
 *       press "Generate Tags", get the platform previews and the tag list, copy them
 *   [C] /tools/og-meta-generator/  the injected comment form is back (the parser was dropping it)
 *   [D] /tools/batch-ai-humanizer/ real user flow: the mode radios and the adversarial-runs
 *       control exist, the pre-flight guards report instead of throwing, and the Clear /
 *       Copy Results buttons work instead of raising a ReferenceError
 *
 * Usage: node test-scripts/bug626-tool-page-js-errors-prod-test.js [baseUrl]
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = (process.argv[2] || process.env.BASE_URL || 'https://tools.scoreroute.com').replace(/\/$/, '');
const ROOT = path.join(__dirname, '..', 'tools');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) { pass++; console.log('    ok   ' + label); }
  else { fail++; failures.push(label + (detail ? ' -> ' + detail : '')); console.log('    FAIL ' + label + (detail ? '  -> ' + detail : '')); }
}
function section(name) { console.log('\n  [' + name + ']'); }

(async () => {
  // The catalogue is manifest.txt (single source of truth) — a directory that holds a page
  // which was never registered is NOT a tool page and is not served.
  const manifest = fs.readFileSync(path.join(ROOT, '..', 'manifest.txt'), 'utf8');
  const slugs = manifest.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => l.split('|')[0]);

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
  try {
    // ---------------------------------------------------------------- [A] site-wide sweep
    section('A] every tool page loads without a JavaScript error (' + slugs.length + ' pages)');
    const broken = [];
    let idx = 0;
    async function worker() {
      while (idx < slugs.length) {
        const slug = slugs[idx++];
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        const errs = [];
        page.on('pageerror', (e) => errs.push('pageerror: ' + e.message.split('\n')[0]));
        page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().split('\n')[0].slice(0, 140)); });
        let status = null;
        try {
          const r = await page.goto(BASE + '/tools/' + slug + '/?cb=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 25000 });
          status = r ? r.status() : null;
        } catch (e) { errs.push('goto: ' + e.message.split('\n')[0]); }
        if (status !== 200 || errs.length) broken.push(slug + ' [' + status + '] ' + errs.join(' | '));
        await ctx.close();
      }
    }
    await Promise.all(Array.from({ length: 6 }, worker));
    ok(broken.length === 0, 'no tool page has a JS error or a non-200 status', broken.slice(0, 8).join(' ;; '));

    // ------------------------------------------------------- [B] og-meta-generator real user
    section('B] /tools/og-meta-generator/ — the generator actually generates');
    const ctx = await browser.newContext();
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push('pageerror: ' + e.message.split('\n')[0]));
    await page.goto(BASE + '/tools/og-meta-generator/?cb=' + Date.now(), { waitUntil: 'load', timeout: 30000 });

    const title = 'Free Online JSON Formatter | DevTools Hub';
    const desc = 'Format and validate JSON in your browser with error positions, no signup, no upload, and instant results every time.';
    await page.fill('#pageTitle', title);
    await page.fill('#pageDesc', desc);
    await page.fill('#ogImage', 'https://tools.scoreroute.com/og-image.png');
    const counter = await page.textContent('#titleCounter');
    ok(counter === title.length + '/60', 'the title counter follows the input', 'got ' + counter);
    const dCounter = await page.textContent('#descCounter');
    ok(dCounter === desc.length + '/160', 'the description counter follows the input', 'got ' + dCounter);

    await page.click('#generateBtn');
    await page.waitForTimeout(200);
    const previews = await page.locator('#previews .preview-item').count();
    ok(previews >= 3, 'three platform previews are rendered', 'got ' + previews);
    const previewText = await page.textContent('#previews');
    ok(previewText.includes(title.slice(0, 25)), 'the preview shows the title');
    const status = await page.textContent('#status');
    ok(status.length > 0, 'the status line reports the result', 'got "' + status + '"');
    ok(/ok$/.test(await page.getAttribute('#status', 'class')), 'a clean input reports success', await page.getAttribute('#status', 'class'));

    await page.click('#copyBtn');
    await page.waitForTimeout(300);
    const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
    ok(clip.includes('<meta property="og:title"') && clip.includes('<meta name="twitter:card"'), 'the clipboard holds the generated tags', 'got ' + JSON.stringify(clip.slice(0, 80)));

    // a too-long title must be reported, not silently accepted
    await page.fill('#pageTitle', 'x'.repeat(70));
    await page.click('#generateBtn');
    await page.waitForTimeout(150);
    ok(/warn/.test(await page.getAttribute('#status', 'class')), 'an over-budget title is reported as a warning', await page.getAttribute('#status', 'class'));

    // ------------------------------------------------------- [C] the injected comment form
    section('C] /tools/og-meta-generator/ — the injected comment UI is present again');
    ok(await page.locator('#comments-section').count() === 1, 'the comments section is rendered');
    ok(await page.locator('#comment-form').count() === 1, 'the comment form is rendered (it used to be dropped by the parser)');
    ok(await page.locator('#comments-list').count() === 1, 'the comment list is rendered');
    ok(errs.length === 0, 'the page loads with no JS error', errs.join(' | '));

    // --------------------------------------------------- [D] batch-ai-humanizer real user
    section('D] /tools/batch-ai-humanizer/ — the batch form exists and its guards report');
    const p2 = await ctx.newPage();
    const errs2 = [];
    p2.on('pageerror', (e) => errs2.push('pageerror: ' + e.message.split('\n')[0]));
    await p2.goto(BASE + '/tools/batch-ai-humanizer/?cb=' + Date.now(), { waitUntil: 'load', timeout: 30000 });
    ok(await p2.locator('input[name="mode"]').count() === 3, 'the three rewrite modes are on the page');
    ok(await p2.locator('#multi-run').count() === 1, 'the adversarial-runs control is on the page');
    ok(await p2.locator('#status').count() === 1, 'the status line exists');
    ok(await p2.locator('#results').count() === 1, 'the results container exists');
    ok(await p2.locator('main').count() === 1, 'the page has exactly one <main>', 'got ' + await p2.locator('main').count());

    await p2.click('button:has-text("Humanize Batch")');
    await p2.waitForTimeout(200);
    const s2 = await p2.textContent('#status');
    ok(/enter texts/i.test(s2 || ''), 'an empty batch is rejected in the UI', 'got "' + s2 + '"');

    // The two buttons that used to call functions that did not exist (ReferenceError on click).
    await p2.fill('#input-text', 'A test text that is deliberately longer than twenty characters.');
    await p2.click('button:has-text("Clear")');
    await p2.waitForTimeout(150);
    const afterClear = await p2.inputValue('#input-text');
    ok(afterClear === '', 'the Clear button empties the input', 'got ' + JSON.stringify(afterClear));
    await p2.click('button:has-text("Copy Results")');
    await p2.waitForTimeout(150);
    const s3 = await p2.textContent('#status');
    ok(/nothing to copy/i.test(s3 || ''), 'the Copy Results button reports instead of throwing', 'got "' + s3 + '"');
    ok(errs2.length === 0, 'the page loads with no JS error', errs2.join(' | '));

    await ctx.close();
  } finally {
    await browser.close();
  }

  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  if (fail) { console.log('\n  ! ' + failures.join('\n  ! ')); process.exit(1); }
  console.log('  green');
})().catch((e) => { console.error('error:', e); process.exit(1); });
