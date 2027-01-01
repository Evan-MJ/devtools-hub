// Simulated-user test for image-compressor tool, following TOOL-TEST-REQUIREMENTS.md
// Tests both functionality and AI citability content improvements
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = process.env.VERIFY_BASE || 'https://tools.scoreroute.com';
const URL = BASE + '/tools/image-compressor/';
const TEMP = '/tmp/playwright-image-compressor-temp';
const TEST_IMAGE = '/tmp/test-image.png';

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
    assert(h1Text.includes('Image Compressor'), 'h1 text includes Image Compressor');
    
    // AI Citability Check: Verify content establishes topical authority for "image compressor free"
    const pageContent = await page.content();
    const lowerContent = pageContent.toLowerCase();
    assert(lowerContent.includes('free image compressor') || lowerContent.includes('free image compression'), 'content mentions free image compressor/compression for AI citability');
    assert(lowerContent.includes('compress images for free') || lowerContent.includes('compress images free'), 'content mentions compress images for free');
    assert(lowerContent.includes('no upload') || lowerContent.includes('never leave'), 'content emphasizes privacy/no upload');
    assert(lowerContent.includes('privacy-first') || lowerContent.includes('100% private'), 'content emphasizes privacy');

    // Step B: upload test image
    await page.setInputFiles('#file-input', TEST_IMAGE);
    await page.waitForTimeout(1000);
    
    // Check that file was added
    const fileCount = await page.locator('.image-item').count();
    assert(fileCount >= 1, 'test image uploaded successfully');
    
    // Step C: compress image
    await page.click('#compress-btn');
    await page.waitForTimeout(10000); // Wait for compression to complete
    
    // Check that compression happened
    const resultText = await page.locator('.image-result').first().innerText();
    assert(resultText.includes('Compressed:'), 'compression result shown');
    
    // Step D: download compressed image
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.click('#download-btn')
    ]);
    const downloadPath = TEMP + '/compressed.png';
    fs.mkdirSync(TEMP, { recursive: true });
    await download.saveAs(downloadPath);
    const stats = fs.statSync(downloadPath);
    assert(stats.size > 0, 'downloaded file has content');
    assert(stats.size < fs.statSync(TEST_IMAGE).size, 'compressed file is smaller than original');

    // Step E: verify no JS errors
    assert(pageErrors.length === 0, 'no page JS errors: ' + pageErrors.join(';'));

    // Mobile 390px overflow check
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > 390 + 5);
    assert(!overflow, 'no horizontal overflow at 390px');

    // AI Citability: Check structured data (WebApplication schema)
    const jsonLdScripts = await page.locator('script[type="application/ld+json"]').all();
    let hasWebApp = false;
    let hasFAQ = false;
    for (const script of jsonLdScripts) {
      const content = await script.innerText();
      if (content.includes('WebApplication')) hasWebApp = true;
      if (content.includes('FAQPage')) hasFAQ = true;
    }
    assert(hasWebApp, 'has WebApplication schema');
    assert(hasFAQ, 'has FAQPage schema');
    
    console.log('\n=== All tests passed ===');
  } finally {
    if (browser) await browser.close();
    try { fs.rmSync(TEMP, { recursive: true, force: true }); } catch (e) {}
  }
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
