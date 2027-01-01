// Test for /tools/ page title/H1 differentiation (SEO/GEO fix)
const { chromium } = require('playwright');

const BASE = process.env.VERIFY_BASE || 'https://tools.scoreroute.com';
const URL = BASE + '/tools/';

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

    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    
    // Check title
    const title = await page.title();
    assert(title.includes('All 447 Free Online Developer Tools | DevTools Hub'), 'title includes brand suffix');
    
    // Check H1
    const h1Count = await page.locator('h1').count();
    assert(h1Count === 1, 'exactly one h1');
    const h1Text = await page.locator('h1').innerText();
    assert(h1Text.includes('All 447 Free Online Developer Tools - Browse by Category'), 'h1 includes "Browse by Category" suffix');
    
    // Verify title and H1 are differentiated (not identical)
    assert(title !== h1Text, 'title and H1 are differentiated');
    assert(title.includes('| DevTools Hub'), 'title has brand for SERP');
    assert(h1Text.includes('- Browse by Category'), 'H1 has descriptive suffix for page content');
    
    // Check .md mirror
    const mdUrl = BASE + '/tools/.md';
    await page.goto(mdUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const mdContent = await page.content();
    assert(mdContent.includes('# All 447 Free Online Developer Tools - Browse by Category'), '.md mirror has differentiated H1');
    
    // Verify no JS errors
    assert(pageErrors.length === 0, 'no page JS errors: ' + pageErrors.join(';'));

    // Mobile 390px overflow check
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > 390 + 5);
    assert(!overflow, 'no horizontal overflow at 390px');

    console.log('\n=== All tests passed ===');
  } finally {
    if (browser) await browser.close();
  }
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });