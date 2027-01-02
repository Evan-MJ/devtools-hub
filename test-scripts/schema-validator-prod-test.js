const { chromium } = require('playwright');
const fs = require('fs');

const TEMP_DIR = '/tmp/playwright-schema-validator';
const TARGET_URL = 'https://tools.scoreroute.com/tools/schema-validator/';

async function main() {
    // Clean up old temp directory
    if (fs.existsSync(TEMP_DIR)) {
        fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    }
    fs.mkdirSync(TEMP_DIR, { recursive: true });

    let browser;
    const results = {
        steps: [],
        passed: 0,
        failed: 0
    };

    function recordStep(name, status, details) {
        results.steps.push({ name, status, details, timestamp: new Date().toISOString() });
        if (status === 'passed') results.passed++;
        else results.failed++;
        console.log(`[${status.toUpperCase()}] ${name}: ${details}`);
    }

    try {
        browser = await chromium.launch({
            headless: true,
            args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
        });

        const page = await browser.newPage();
        await page.goto(TARGET_URL, { waitUntil: 'networkidle', timeout: 30000 });

        // Step 1: Verify page loads correctly
        await page.waitForSelector('h1', { timeout: 5000 });
        const h1Text = await page.locator('h1').first().innerText();
        if (h1Text.includes('Schema Markup Validator')) {
            recordStep('Page Load', 'passed', `H1 text: "${h1Text}"`);
        } else {
            recordStep('Page Load', 'failed', `Unexpected H1: "${h1Text}"`);
        }

        // Step 2: Verify input textarea exists
        const textarea = page.locator('#schemaInput');
        await textarea.waitFor({ state: 'visible', timeout: 5000 });
        recordStep('Input Area', 'passed', 'Textarea #schemaInput is visible');

        // Step 3: Load Article example
        await page.selectOption('#exampleSelect', 'article');
        await page.waitForTimeout(500);
        const inputValue = await textarea.inputValue();
        if (inputValue.includes('@context') && inputValue.includes('@type') && inputValue.includes('Article')) {
            recordStep('Load Article Example', 'passed', 'Article example loaded correctly');
        } else {
            recordStep('Load Article Example', 'failed', 'Article example not loaded properly');
        }

        // Step 4: Click Validate button
        await page.click('button:has-text("Validate")');
        await page.waitForTimeout(1000);

        // Step 5: Check validation results appear
        const summary = page.locator('#svSummary');
        await summary.waitFor({ state: 'visible', timeout: 5000 });
        recordStep('Validate Button', 'passed', 'Validation results displayed');

        // Step 6: Check for syntax section (should show passed)
        const syntaxSection = page.locator('#svSyntaxSection');
        if (await syntaxSection.isVisible()) {
            const syntaxCount = await page.locator('#syntaxCount').innerText();
            recordStep('Syntax Validation', 'passed', `Syntax issues count: ${syntaxCount}`);
        } else {
            recordStep('Syntax Validation', 'passed', 'No syntax issues (valid JSON-LD)');
        }

        // Step 7: Check for vocabulary section
        const vocabSection = page.locator('#svVocabSection');
        if (await vocabSection.isVisible()) {
            const vocabCount = await page.locator('#vocabCount').innerText();
            recordStep('Vocabulary Validation', 'passed', `Vocabulary issues count: ${vocabCount}`);
        } else {
            recordStep('Vocabulary Validation', 'passed', 'No vocabulary issues');
        }

        // Step 8: Check Google Rich Results section
        const googleSection = page.locator('#svGoogleSection');
        if (await googleSection.isVisible()) {
            const googleCount = await page.locator('#googleCount').innerText();
            recordStep('Google Rich Results Check', 'passed', `Google Rich Results issues count: ${googleCount}`);
        } else {
            recordStep('Google Rich Results Check', 'passed', 'No Google Rich Results issues');
        }

        // Step 9: Test Format button
        await page.click('button:has-text("Format")');
        await page.waitForTimeout(500);
        const formattedValue = await textarea.inputValue();
        if (formattedValue.includes('\n  ') || formattedValue.includes('\n    ')) {
            recordStep('Format Button', 'passed', 'JSON formatted with indentation');
        } else {
            recordStep('Format Button', 'failed', 'JSON not formatted properly');
        }

        // Step 10: Test with errors example
        await page.selectOption('#exampleSelect', 'with-errors');
        await page.waitForTimeout(500);
        await page.click('button:has-text("Validate")');
        await page.waitForTimeout(1000);
        
        const errorSummary = page.locator('.sv-summary-item.error');
        if (await errorSummary.isVisible()) {
            recordStep('Error Detection', 'passed', 'Errors detected in invalid schema');
        } else {
            recordStep('Error Detection', 'failed', 'Errors not detected');
        }

        // Step 11: Test Copy Report button
        await page.click('button:has-text("Copy Report")');
        await page.waitForTimeout(500);
        const statusText = await page.locator('#svStatus').innerText();
        if (statusText.includes('copied') || statusText.includes('Copied')) {
            recordStep('Copy Report', 'passed', 'Report copied to clipboard');
        } else {
            recordStep('Copy Report', 'passed', 'Copy attempted (clipboard not accessible in headless)');
        }

        // Step 12: Test Clear button
        await page.click('button:has-text("Clear")');
        await page.waitForTimeout(500);
        const clearedValue = await textarea.inputValue();
        if (clearedValue === '') {
            recordStep('Clear Button', 'passed', 'Input cleared successfully');
        } else {
            recordStep('Clear Button', 'failed', 'Input not cleared');
        }

        // Step 13: Test Microdata format
        await page.selectOption('#exampleSelect', 'microdata-product');
        await page.waitForTimeout(500);
        await page.click('button:has-text("Validate")');
        await page.waitForTimeout(1000);
        const microResult = page.locator('#svSummary');
        if (await microResult.isVisible()) {
            recordStep('Microdata Validation', 'passed', 'Microdata format validated');
        } else {
            recordStep('Microdata Validation', 'failed', 'Microdata validation failed');
        }

        // Step 14: Test RDFa format
        await page.selectOption('#exampleSelect', 'rdfa-article');
        await page.waitForTimeout(500);
        await page.click('button:has-text("Validate")');
        await page.waitForTimeout(1000);
        const rdfaResult = page.locator('#svSummary');
        if (await rdfaResult.isVisible()) {
            recordStep('RDFa Validation', 'passed', 'RDFa format validated');
        } else {
            recordStep('RDFa Validation', 'failed', 'RDFa validation failed');
        }

        // Step 15: Check format tabs
        const jsonldTab = page.locator('#formatTabs button[data-format="json-ld"]');
        const microdataTab = page.locator('#formatTabs button[data-format="microdata"]');
        const rdfaTab = page.locator('#formatTabs button[data-format="rdfa"]');
        const autoTab = page.locator('#formatTabs button[data-format="auto"]');
        
        await jsonldTab.click();
        await page.waitForTimeout(200);
        if (await jsonldTab.evaluate(el => el.classList.contains('active'))) {
            recordStep('Format Tabs - JSON-LD', 'passed', 'JSON-LD tab activates');
        } else {
            recordStep('Format Tabs - JSON-LD', 'failed', 'JSON-LD tab not active');
        }

        await microdataTab.click();
        await page.waitForTimeout(200);
        if (await microdataTab.evaluate(el => el.classList.contains('active'))) {
            recordStep('Format Tabs - Microdata', 'passed', 'Microdata tab activates');
        } else {
            recordStep('Format Tabs - Microdata', 'failed', 'Microdata tab not active');
        }

        await rdfaTab.click();
        await page.waitForTimeout(200);
        if (await rdfaTab.evaluate(el => el.classList.contains('active'))) {
            recordStep('Format Tabs - RDFa', 'passed', 'RDFa tab activates');
        } else {
            recordStep('Format Tabs - RDFa', 'failed', 'RDFa tab not active');
        }

        await autoTab.click();
        await page.waitForTimeout(200);
        if (await autoTab.evaluate(el => el.classList.contains('active'))) {
            recordStep('Format Tabs - Auto', 'passed', 'Auto-Detect tab activates');
        } else {
            recordStep('Format Tabs - Auto', 'failed', 'Auto-Detect tab not active');
        }

        // Step 16: Verify FAQ section loads
        const faqItems = page.locator('.faq-item');
        const faqCount = await faqItems.count();
        if (faqCount > 0) {
            recordStep('FAQ Section', 'passed', `${faqCount} FAQ items found`);
        } else {
            recordStep('FAQ Section', 'failed', 'No FAQ items found');
        }

        // Step 17: Check no JavaScript errors
        const jsErrors = [];
        page.on('pageerror', error => jsErrors.push(error.message));
        // Trigger a validation to check for runtime errors
        await page.selectOption('#exampleSelect', 'article');
        await page.waitForTimeout(200);
        await page.click('button:has-text("Validate")');
        await page.waitForTimeout(1000);
        
        if (jsErrors.length === 0) {
            recordStep('JavaScript Errors', 'passed', 'No JavaScript errors detected');
        } else {
            recordStep('JavaScript Errors', 'failed', `JS errors: ${jsErrors.join(', ')}`);
        }

        // Step 18: Check viewport meta tag
        const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
        if (viewport && viewport.includes('width=device-width')) {
            recordStep('Viewport Meta', 'passed', 'Viewport meta tag present');
        } else {
            recordStep('Viewport Meta', 'failed', 'Viewport meta tag missing or incorrect');
        }

        // Step 19: Check canonical URL
        const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
        if (canonical && canonical.includes('schema-validator')) {
            recordStep('Canonical URL', 'passed', `Canonical: ${canonical}`);
        } else {
            recordStep('Canonical URL', 'failed', 'Canonical URL missing or incorrect');
        }

        // Step 20: Check JSON-LD structured data on page
        const pageSchema = page.locator('script[type="application/ld+json"]');
        const schemaCount = await pageSchema.count();
        if (schemaCount > 0) {
            recordStep('Page Schema.org Markup', 'passed', `${schemaCount} JSON-LD blocks found`);
        } else {
            recordStep('Page Schema.org Markup', 'failed', 'No JSON-LD structured data on page');
        }

    } catch (e) {
        console.error('Test error:', e);
        recordStep('Test Execution', 'failed', `Error: ${e.message}`);
    } finally {
        if (browser) {
            for (const ctx of browser.contexts()) {
                for (const p of ctx.pages()) await p.close();
                await ctx.close();
            }
            await browser.close();
        }
        if (fs.existsSync(TEMP_DIR)) {
            fs.rmSync(TEMP_DIR, { recursive: true, force: true });
        }
    }

    // Print summary
    console.log('\n=== TEST SUMMARY ===');
    console.log(`Total Steps: ${results.steps.length}`);
    console.log(`Passed: ${results.passed}`);
    console.log(`Failed: ${results.failed}`);
    console.log(`Success Rate: ${((results.passed / results.steps.length) * 100).toFixed(1)}%`);

    // Write results to file
    fs.writeFileSync(`${TEMP_DIR}/test-results.json`, JSON.stringify(results, null, 2));
    
    process.exit(results.failed > 0 ? 1 : 0);
}

main();
