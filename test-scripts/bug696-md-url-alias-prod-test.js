// BUG-696 production test: an AI agent must be able to read every page's
// markdown mirror under BOTH URL forms.
//
// What is being tested (the defect this closes):
//   every TOOL page answered /tools/x.md AND /tools/x/.md, but the six
//   root-level directory pages answered only the slashed form. /about.md,
//   /privacy.md, /contact.md, /subprocessors.md, /whats-new.md and /tools.md
//   returned HTTP 404 with an HTML error page. An agent that normalises a URL
//   (drops the trailing slash, appends .md) got a 404 on 6 pages — the
//   concrete root cause behind `agentimization/markdown-url-support`
//   ("9/10 sampled pages support .md URLs").
//
// The user story, played as a real agent would play it:
//   [A] open the page in a browser, read the markdown alternate it advertises
//   [B] fetch that advertised URL            -> markdown
//   [C] fetch the NORMALISED url (no slash)   -> the SAME markdown
//   [D] HEAD the normalised url               -> 200, no body
//
// Usage: node test-scripts/bug696-md-url-alias-prod-test.js
import { chromium } from 'playwright';
import { existsSync, rmSync } from 'node:fs';

const BASE = process.env.SITE_BASE || 'https://tools.scoreroute.com';
const TEMP_DIR = '/tmp/playwright-bug696';
const ROOT_PAGES = ['about', 'privacy', 'contact', 'subprocessors', 'whats-new', 'tools'];

let fails = 0;
const assert = (name, cond, detail) => {
  console.log((cond ? '  PASS ' : '  FAIL ') + name + (detail ? ' — ' + detail : ''));
  if (!cond) fails++;
};

async function main() {
  if (existsSync(TEMP_DIR)) rmSync(TEMP_DIR, { recursive: true, force: true });

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const jsErrors = [];
  page.on('pageerror', (e) => jsErrors.push(String(e)));

  try {
    for (const name of ROOT_PAGES) {
      console.log('\n  [' + name + ']');

      // [A] the page advertises its mirror
      await page.goto(BASE + '/' + name + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
      const alternate = await page.getAttribute('link[rel="alternate"][type="text/markdown"]', 'href');
      assert('[A] the page advertises a markdown alternate',
        !!alternate && alternate.startsWith(BASE) && alternate.endsWith('.md'), alternate || 'none');

      // [B] the advertised mirror is markdown
      const advertised = await context.request.get(alternate);
      const advertisedBody = await advertised.text();
      assert('[B] the advertised mirror answers 200 text/markdown',
        advertised.status() === 200 && (advertised.headers()['content-type'] || '').includes('text/markdown'),
        advertised.status() + ' ' + advertised.headers()['content-type']);
      assert('[B] the mirror is real markdown (starts with an H1)',
        /^#\s+\S/m.test(advertisedBody), JSON.stringify(advertisedBody.slice(0, 60)));
      assert('[B] the mirror names its own canonical URL',
        advertisedBody.includes('URL: ' + BASE + '/' + name + '/'),
        advertisedBody.split('\n').find((l) => l.startsWith('URL: ')) || 'no URL line');

      // [C] the NORMALISED form (what an agent asks for when it drops the slash)
      const normalised = BASE + '/' + name + '.md';
      const res = await context.request.get(normalised);
      const body = await res.text();
      assert('[C] the normalised URL answers 200 text/markdown',
        res.status() === 200 && (res.headers()['content-type'] || '').includes('text/markdown'),
        res.status() + ' ' + res.headers()['content-type']);
      assert('[C] it is the SAME mirror as the canonical form',
        body === advertisedBody,
        body.length + ' bytes vs ' + advertisedBody.length + ' bytes');
      assert('[C] it carries the mirror headers an agent needs',
        (res.headers()['x-robots-tag'] || '').includes('noindex'),
        'x-robots-tag: ' + (res.headers()['x-robots-tag'] || 'none'));

      // [D] HEAD must answer 200 with no body (audit bots probe with HEAD)
      const head = await context.request.head(normalised);
      const headBody = await head.text();
      assert('[D] HEAD answers 200 with no body', head.status() === 200 && headBody === '',
        head.status() + ' ' + JSON.stringify(headBody.slice(0, 40)));
    }

    // A URL that is NOT a page must not be answered by the alias.
    const nope = await context.request.get(BASE + '/definitely-not-a-page.md');
    assert('[E] an unknown .md URL is still a 404', nope.status() === 404, String(nope.status()));

    // A tool page keeps both forms (the catchall already did this).
    const toolFlat = await context.request.get(BASE + '/tools/json-diff.md');
    const toolSlash = await context.request.get(BASE + '/tools/json-diff/.md');
    assert('[E] a tool page still answers both forms with the same mirror',
      toolFlat.status() === 200 && toolSlash.status() === 200 &&
      (await toolFlat.text()) === (await toolSlash.text()),
      toolFlat.status() + '/' + toolSlash.status());

    assert('[E] 0 JavaScript errors while browsing the pages', jsErrors.length === 0, jsErrors.join(' | '));
  } finally {
    for (const ctx of browser.contexts()) {
      for (const p of ctx.pages()) await p.close();
      await ctx.close();
    }
    await browser.close();
    if (existsSync(TEMP_DIR)) rmSync(TEMP_DIR, { recursive: true, force: true });
  }

  console.log(fails ? `\n${fails} FAIL` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
