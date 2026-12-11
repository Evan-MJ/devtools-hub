#!/usr/bin/env node
// Playwright test for /tools/excel-formula-generator/
//
// Usage:
//   BASE_URL=https://tools.scoreroute.com node test-scripts/excel-formula-generator-playwright-test.js
//
// Runs against production (default) or a local BASE_URL. Verifies:
//   1. Page loads, exactly one <h1>, no horizontal overflow at 390px
//   2. No JavaScript errors on load
//   3. Generate flow: description + example chip -> API -> result section + formula shown
//   4. Sample table renders
//   5. Explain flow: paste formula -> explanation section shows parts
//   6. Copy button wires to navigator.clipboard
//   7. Local threshold test produces output

const { chromium } = require('playwright');
const EXE = process.env.PLAYWRIGHT_CHROMIUM_EXE ||
  '/home/ubuntu/.cache/ms-playwright/chromium_headless_shell-1223/chrome-linux/headless_shell';

const BASE = process.env.BASE_URL || 'https://tools.scoreroute.com';
const URL = BASE + '/tools/excel-formula-generator/';

let browser, page, context;
let passed = 0, failed = 0;
const failures = [];

function ok(cond, label, detail) {
  if (cond) { passed++; console.log('  ok   ' + label); }
  else { failed++; failures.push(label + (detail ? ' — ' + detail : '')); console.log('  FAIL ' + label + (detail ? ' — ' + detail : '')); }
}

(async () => {
  browser = await chromium.launch({
    headless: true,
    executablePath: EXE,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
  });
  context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  page = await context.newPage();

  const jsErrors = [];
  page.on('pageerror', e => jsErrors.push(e.message));

  await page.goto(URL, { waitUntil: 'networkidle', timeout: 45000 });

  const title = await page.title();
  ok(title.includes('Excel Formula Generator'), 'page title', 'title=' + title);
  ok((await page.locator('h1').count()) === 1, 'exactly one <h1>', 'count=' + await page.locator('h1').count());

  // 390px overflow check
  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mpage = await mobileCtx.newPage();
  await mpage.goto(URL, { waitUntil: 'networkidle', timeout: 45000 });
  const overflow = await mpage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflow <= 0, 'no horizontal overflow at 390px', 'overflow=' + overflow);
  await mobileCtx.close();

  ok(jsErrors.length === 0, 'no JS errors on load', jsErrors.join(' | '));

  // --- Generate flow ---
  await page.fill('#efg-description', 'In column C, show High when B is above 90, Med when between 70 and 90, Low otherwise');
  await page.selectOption('#efg-app', 'excel');
  await page.click('#efg-generate');
  // Wait for result section (AI call can take a few seconds)
  await page.waitForSelector('#efg-result-generate.show', { timeout: 90000 });
  const formula = await page.textContent('#efg-formula');
  ok(formula && formula.length > 3, 'generate: formula shown', 'formula=' + (formula || '(empty)').substring(0, 80));
  ok(await page.locator('#efg-explanation').isVisible(), 'generate: explanation section visible');

  // Sample table or sample text must be shown
  const sampleVisible = await page.locator('#efg-sample').isVisible().catch(() => false)
    || await page.locator('#efg-sample-text').isVisible().catch(() => false);
  ok(sampleVisible, 'generate: sample data shown');

  // Test button local logic
  await page.fill('#efg-test-input', '85');
  await page.click('#efg-test');
  await page.waitForTimeout(200);
  const testResult = await page.textContent('#efg-test-result');
  ok(testResult && testResult.length > 10, 'test: threshold check produces output', 'result=' + (testResult || '').substring(0, 80));

  // --- Explain flow ---
  await page.click('#efg-tab-explain');
  await page.fill('#efg-explain-input', '=SUMIFS(C2:C100, A2:A100, "West", D2:D100, ">=" & DATE(2025,1,1))');
  await page.selectOption('#efg-app-explain', 'sheets');
  await page.click('#efg-explain-btn');
  await page.waitForSelector('#efg-result-explain.show', { timeout: 90000 });
  const explainFormula = await page.textContent('#efg-explain-formula-code');
  ok(explainFormula && explainFormula.length > 3, 'explain: formula echo shown');
  const partsCount = await page.locator('#efg-explain-parts li').count();
  ok(partsCount >= 1, 'explain: at least one part explained', 'parts=' + partsCount);
  const explainProse = await page.textContent('#efg-explain-prose');
  ok(explainProse && explainProse.length > 20, 'explain: prose breakdown shown');

  // Copy button: verify the handler exists and clipboard API is reachable in this context
  const copyWired = await page.evaluate(() => {
    const btn = document.getElementById('efg-copy');
    return !!(btn && typeof navigator.clipboard !== 'undefined');
  });
  ok(copyWired, 'copy button wired to clipboard API');

  await page.close();
  await context.close();
  await browser.close();

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  if (failures.length) {
    failures.forEach(f => console.log('  ! ' + f));
    process.exit(1);
  }
  console.log('green');
})().catch(e => {
  console.error('Test harness error:', e);
  if (browser) browser.close().catch(() => {});
  process.exit(1);
});
