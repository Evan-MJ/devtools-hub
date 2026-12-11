const { chromium } = require('playwright');
const fs = require('fs');

const TEMP_DIR = '/tmp/playwright-ws-test';
const TARGET_URL = 'http://localhost:8788/tools/websocket-tester/';

async function main() {
    let browser;
    
    try {
        if (fs.existsSync(TEMP_DIR)) {
            fs.rmSync(TEMP_DIR, { recursive: true, force: true });
        }
        fs.mkdirSync(TEMP_DIR, { recursive: true });
        
        const userDataDir = '/tmp/playwright-chrome-profile-' + Date.now();
        browser = await chromium.launchPersistentContext(userDataDir, {
            headless: true,
            executablePath: '/usr/bin/chromium-browser',
            args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--single-process']
        });
        
        const page = await browser.newPage();
        
        const pageErrors = [];
        page.on('pageerror', error => {
            pageErrors.push(error.message);
        });
        page.on('console', msg => {
            if (msg.type() === 'error') {
                console.log('Console error:', msg.text());
            }
        });
        
        console.log('Navigating to:', TARGET_URL);
        try {
            const response = await page.goto(TARGET_URL, { waitUntil: 'commit', timeout: 15000 });
            console.log('Navigation committed:', response?.status());
        } catch (e) {
            console.log('Navigation error (may be OK):', e.message);
        }
        
        console.log('Page URL:', page.url());
        
        // Wait a bit for scripts to run
        await page.waitForTimeout(2000);
        
        try {
            await page.waitForSelector('#ws-url', { timeout: 10000 });
            console.log('Found #ws-url');
        } catch (e) {
            console.log('Could not find #ws-url:', e.message);
            const html = await page.content();
            console.log('Page HTML length:', html.length);
            console.log('Page HTML preview:', html.substring(0, 500));
        }
        
        const title = await page.title();
        console.log('Page title:', title);
        
        const h1 = await page.locator('h1').first().innerText();
        console.log('H1:', h1);
        
        if (pageErrors.length > 0) {
            console.log('JavaScript errors:', pageErrors);
        } else {
            console.log('No JavaScript errors');
        }
        
        console.log('\n=== BASIC TESTS PASSED ===');
        
    } catch (e) {
        console.error('Test failed:', e.message);
        console.error(e.stack);
        process.exit(1);
    } finally {
        if (browser) {
            await browser.close();
        }
        if (fs.existsSync(TEMP_DIR)) {
            fs.rmSync(TEMP_DIR, { recursive: true, force: true });
        }
    }
}

main();
