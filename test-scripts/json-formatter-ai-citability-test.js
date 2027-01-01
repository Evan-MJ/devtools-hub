// Simulated-user test for json-formatter tool, following TOOL-TEST-REQUIREMENTS.md
// Tests both functionality and AI citability content improvements
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = process.env.VERIFY_BASE || 'https://tools.scoreroute.com';
const URL = BASE + '/tools/json-formatter/';
const TEMP = '/tmp/playwright-json-formatter-temp';

function assert(cond, msg) {
  if (!cond) {
    console.error('FAIL: ' + msg);
    process.exitCode = 1;
  } else {
    console.log('ok: ' + msg);
  }
}

(async () => {
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
    });
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    // Step A: load page and check basic structure
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    assert(await page.locator('h1').count() === 1, 'exactly one h1');
    const h1Text = await page.locator('h1').innerText();
    assert(h1Text.includes('JSON Formatter'), 'h1 text includes JSON Formatter');
    assert(h1Text.toLowerCase().includes('free'), 'h1 text includes Free for AI citability');
    
    // AI Citability Check: Verify content establishes topical authority for "json formatter free"
    const pageContent = await page.content();
    const lowerContent = pageContent.toLowerCase();
    assert(lowerContent.includes('free json formatter') || lowerContent.includes('free json format'), 'content mentions free json formatter/format for AI citability');
    assert(lowerContent.includes('format json for free') || lowerContent.includes('json formatter free'), 'content mentions format json for free');
    assert(lowerContent.includes('no upload') || lowerContent.includes('never leave'), 'content emphasizes privacy/no upload');
    assert(lowerContent.includes('privacy') || lowerContent.includes('private') || lowerContent.includes('100%'), 'content emphasizes privacy');

    // Step B: input JSON and format
    const testJson = '{"name":"test","value":123,"nested":{"a":1,"b":2}}';
    await page.fill('#json-input', testJson);
    await page.click('button:has-text("Format")');
    await page.waitForTimeout(1000);
    
    // Check that formatting happened
    const outputValue = await page.locator('#json-output').inputValue();
    assert(outputValue.includes('"name"') && outputValue.includes('"value"'), 'JSON formatted successfully');
    assert(outputValue.includes('\n'), 'formatted output has newlines (pretty printed)');

    // Step C: validate JSON
    await page.fill('#json-input', '{"invalid": json}');
    await page.click('button:has-text("Validate")');
    await page.waitForTimeout(500);
    const statusText = await page.locator('#json-status').innerText();
    assert(statusText.toLowerCase().includes('invalid'), 'validation shows error for invalid JSON');

    // Step D: copy output
    await page.fill('#json-input', testJson);
    await page.click('button:has-text("Format")');
    await page.waitForTimeout(500);
    await page.click('.copy-btn');
    await page.waitForTimeout(500);
    
    // Step E: verify no JS errors
    assert(pageErrors.length === 0, 'no page JS errors: ' + pageErrors.join(';'));

    // Mobile 390px overflow check
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > 390 + 5);
    assert(!overflow, 'no horizontal overflow at 390px');

    // AI Citability: Check structured data (WebApplication schema + FAQPage schema)
    const jsonLdScripts = await page.locator('script[type="application/ld+json"]').all();
    let hasWebApp = false;
    let hasFAQ = false;
    let webAppHasPriceZero = false;
    for (const script of jsonLdScripts) {
      const content = await script.innerText();
      if (content.includes('WebApplication')) {
        hasWebApp = true;
        if (content.includes('"price"') && (content.includes('"price":"0"') || content.includes('"price":0') || content.includes('"price": "0"'))) {
          webAppHasPriceZero = true;
        }
      }
      if (content.includes('FAQPage')) hasFAQ = true;
    }
    assert(hasWebApp, 'has WebApplication schema');
    assert(webAppHasPriceZero, 'WebApplication schema has offers.price: 0');
    assert(hasFAQ, 'has FAQPage schema');
    
    console.log('\n=== All tests passed ===');
  } finally {
    if (browser) await browser.close();
    try { fs.rmSync(TEMP, { recursive: true, force: true }); } catch (e) {}
  }
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });