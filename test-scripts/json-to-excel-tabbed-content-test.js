// Simulated-user test for json-to-excel tool tabbed content fix (BUG-704)
// Verifies all sheet previews are in DOM for AI visibility (not just active tab)
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = process.env.VERIFY_BASE || 'https://tools.scoreroute.com';
const URL = BASE + '/tools/json-to-excel/';
const TEMP = '/tmp/playwright-json-to-excel-tabbed-temp';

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
    // Clean up temp directory
    if (fs.existsSync(TEMP)) {
      fs.rmSync(TEMP, { recursive: true, force: true });
    }

    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
    });
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    // Step A: Load page with nested JSON sample (multiple sheets)
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    
    // Load nested sample which creates multiple sheets
    await page.click('button:has-text("Sample: Nested Objects")');
    await page.waitForTimeout(500);
    
    // Click Preview to generate sheet tabs
    await page.click('button:has-text("Preview Table")');
    await page.waitForTimeout(1000);
    
    // Verify basic page structure
    assert(await page.locator('h1').count() === 1, 'exactly one h1');
    const h1Text = await page.locator('h1').innerText();
    assert(h1Text.includes('JSON to Excel'), 'h1 text includes JSON to Excel');
    
    // Step B: Verify sheet tabs exist
    const tabs = page.locator('#sheetTabs .jte-sheet-tab');
    const tabCount = await tabs.count();
    assert(tabCount >= 2, 'multiple sheet tabs created (nested sample should have 3 sheets)');
    
    // Step C: Verify ALL sheet previews are in DOM (AI visibility fix)
    // The fix creates all previews at once with CSS display: none/block
    const previews = page.locator('.jte-sheet-preview');
    const previewCount = await previews.count();
    assert(previewCount === tabCount, 'all sheet previews exist in DOM (not just active)');
    
    // Verify each preview has proper structure
    for (let i = 0; i < previewCount; i++) {
      const preview = previews.nth(i);
      assert(await preview.locator('table.jte-preview-table').count() === 1, `preview ${i} has table`);
      assert(await preview.locator('thead th').count() > 0, `preview ${i} has header row`);
      assert(await preview.locator('tbody tr').count() > 0, `preview ${i} has data rows`);
    }
    
    // Step D: Verify ARIA attributes for accessibility
    for (let i = 0; i < tabCount; i++) {
      const tab = tabs.nth(i);
      const ariaSelected = await tab.getAttribute('aria-selected');
      const ariaControls = await tab.getAttribute('aria-controls');
      const role = await tab.getAttribute('role');
      assert(role === 'tab', `tab ${i} has role="tab"`);
      assert(ariaControls === `jte-sheet-preview-${i}`, `tab ${i} has aria-controls`);
      if (i === 0) {
        assert(ariaSelected === 'true', `first tab has aria-selected="true"`);
      } else {
        assert(ariaSelected === 'false', `tab ${i} has aria-selected="false"`);
      }
    }
    
    // Verify preview panels have proper ARIA
    for (let i = 0; i < previewCount; i++) {
      const preview = previews.nth(i);
      const role = await preview.getAttribute('role');
      const ariaLabelledby = await preview.getAttribute('aria-labelledby');
      assert(role === 'tabpanel', `preview ${i} has role="tabpanel"`);
      assert(ariaLabelledby === `jte-sheet-tab-${i}`, `preview ${i} has aria-labelledby`);
    }
    
    // Step E: Test tab switching works
    if (tabCount > 1) {
      await tabs.nth(1).click();
      await page.waitForTimeout(300);
      
      // Check active tab updated
      const tab1AriaSelected = await tabs.nth(1).getAttribute('aria-selected');
      const tab0AriaSelected = await tabs.nth(0).getAttribute('aria-selected');
      assert(tab1AriaSelected === 'true', 'second tab becomes active after click');
      assert(tab0AriaSelected === 'false', 'first tab becomes inactive after click');
      
      // Check preview visibility updated
      const preview1Display = await previews.nth(1).evaluate(el => getComputedStyle(el).display);
      const preview0Display = await previews.nth(0).evaluate(el => getComputedStyle(el).display);
      assert(preview1Display === 'block', 'second preview visible after click');
      assert(preview0Display === 'none', 'first preview hidden after click');
    }
    
    // Step F: Test Clear functionality resets everything
    await page.click('button:has-text("Clear")');
    await page.waitForTimeout(300);
    
    const tabsAfterClear = await page.locator('#sheetTabs .jte-sheet-tab').count();
    const previewsAfterClear = await page.locator('.jte-sheet-preview').count();
    assert(tabsAfterClear === 0, 'tabs cleared after Clear button');
    assert(previewsAfterClear === 0, 'previews cleared after Clear button');
    
    // Step G: Verify no JS errors
    assert(pageErrors.length === 0, 'no page JS errors: ' + pageErrors.join('; '));
    
    // Step H: Mobile 390px overflow check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > 390 + 5);
    assert(!overflow, 'no horizontal overflow at 390px');
    
    // Step I: Verify conversion still works
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.fill('#jte-input', '[{"name":"test","value":123}]');
    await page.click('button:has-text("Convert to Excel")');
    await page.waitForTimeout(2000);
    
    // Check success message
    const successEl = page.locator('#jte-success');
    await successEl.waitFor({ state: 'visible', timeout: 10000 });
    const successText = await successEl.innerText();
    assert(successText.includes('Downloaded'), 'conversion works and shows success');
    
    console.log('\n=== All tests passed ===');
  } finally {
    if (browser) await browser.close();
    try { fs.rmSync(TEMP, { recursive: true, force: true }); } catch (e) {}
  }
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });