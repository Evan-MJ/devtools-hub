// Simulated-user test for generators category page AI citability
// Tests content establishes topical authority for "generators free" queries
const { chromium } = require('playwright');

const BASE = process.env.VERIFY_BASE || 'https://tools.scoreroute.com';
const URL = BASE + '/tools/generators/';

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
    assert(h1Text.includes('Generators'), 'h1 text includes Generators');
    assert(h1Text.includes('Secrets & Identifiers'), 'h1 includes Secrets & Identifiers tail');

    // AI Citability Check: Verify content establishes topical authority for "generators free"
    const pageContent = await page.content();
    const lowerContent = pageContent.toLowerCase();
    
    // Core topical authority keywords
    assert(lowerContent.includes('free online generators') || lowerContent.includes('free generators'), 'content mentions free online generators');
    assert(lowerContent.includes('generator tools') || lowerContent.includes('generation tools'), 'content mentions generator tools');
    assert(lowerContent.includes('password generator'), 'content mentions password generator');
    assert(lowerContent.includes('qr code') || lowerContent.includes('qr generator'), 'content mentions QR code/generator');
    assert(lowerContent.includes('uuid generator'), 'content mentions UUID generator');
    assert(lowerContent.includes('random generator') || lowerContent.includes('random number'), 'content mentions random generator');
    assert(lowerContent.includes('secure') || lowerContent.includes('cryptographic'), 'content emphasizes security');
    assert(lowerContent.includes('browser') || lowerContent.includes('client-side') || lowerContent.includes('local'), 'content emphasizes browser-based/local processing');
    assert(lowerContent.includes('no signup') || lowerContent.includes('no upload') || lowerContent.includes('private'), 'content emphasizes privacy/no signup');
    
    // Check for FAQ section with relevant Q&A
    const faqItems = await page.locator('.faq-item, details').count();
    assert(faqItems >= 3, 'has FAQ section with multiple items');

    // Check structured data (BreadcrumbList + FAQPage schema)
    const jsonLdScripts = await page.locator('script[type="application/ld+json"]').all();
    let hasBreadcrumb = false;
    let hasFAQ = false;
    for (const script of jsonLdScripts) {
      const content = await script.innerText();
      if (content.includes('BreadcrumbList')) hasBreadcrumb = true;
      if (content.includes('FAQPage')) hasFAQ = true;
    }
    assert(hasBreadcrumb, 'has BreadcrumbList schema');
    assert(hasFAQ, 'has FAQPage schema');

    // Check meta description includes brand and keywords
    const metaDesc = await page.locator('meta[name="description"]').getAttribute('content');
    assert(metaDesc && metaDesc.toLowerCase().includes('devtools hub'), 'meta description includes brand');
    assert(metaDesc && (metaDesc.toLowerCase().includes('password') || metaDesc.toLowerCase().includes('qr') || metaDesc.toLowerCase().includes('uuid')), 'meta description includes primary keywords');

    // Mobile 390px overflow check
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > 390 + 5);
    assert(!overflow, 'no horizontal overflow at 390px');

    // Verify no JS errors
    assert(pageErrors.length === 0, 'no page JS errors: ' + pageErrors.join(';'));

    console.log('\n=== All tests passed ===');
  } finally {
    if (browser) await browser.close();
  }
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });