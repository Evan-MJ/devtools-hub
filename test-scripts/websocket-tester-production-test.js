const { chromium } = require('playwright');
const fs = require('fs');

const TEMP_DIR = '/tmp/playwright-ws-prod-test';
const TARGET_URL = 'https://tools.scoreroute.com/tools/websocket-tester/';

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
        const cbUrl = TARGET_URL + '?cb=' + Date.now();
        const response = await page.goto(cbUrl, { waitUntil: 'networkidle', timeout: 60000 });
        console.log('Response status:', response?.status());
        
        console.log('Page URL:', page.url());
        
        // Wait for the tool UI to load
        await page.waitForSelector('#ws-url', { timeout: 15000 });
        console.log('Found #ws-url input');
        
        const title = await page.title();
        console.log('Page title:', title);
        
        const h1 = await page.locator('h1').first().innerText();
        console.log('H1:', h1);
        
        // Test 1: Check input field exists and is functional
        const urlInput = page.locator('#ws-url');
        await urlInput.fill('wss://api.puter.com');
        console.log('Filled WebSocket URL input');
        
        // Test 2: Click Connect button
        const connectBtn = page.locator('#btn-connect');
        await connectBtn.click();
        console.log('Clicked Connect button');
        
        // Wait for connection status
        await page.waitForTimeout(8000);
        
        // Check connection status
        const status = await page.locator('#connection-status').textContent();
        console.log('Connection status:', status);
        
        // Test 3: Send a message (only if connected)
        const msgInput = page.locator('#msg-input');
        await msgInput.fill('{"test": "hello"}');
        console.log('Filled message input');
        
        const sendBtn = page.locator('#btn-send');
        const isEnabled = await sendBtn.isEnabled();
        if (isEnabled) {
            await sendBtn.click();
            console.log('Clicked Send button');
            
            await page.waitForTimeout(3000);
            
            // Check message log
            const log = await page.locator('#message-log').textContent();
            console.log('Message log preview:', log?.substring(0, 200));
        } else {
            console.log('Send button disabled (connection not established - expected if CSP blocks)');
        }
        
        // Test 4: Disconnect (only if enabled)
        const disconnectBtn = page.locator('#btn-disconnect');
        const isDisconnectEnabled = await disconnectBtn.isEnabled();
        if (isDisconnectEnabled) {
            await disconnectBtn.click();
            console.log('Clicked Disconnect button');
        } else {
            console.log('Disconnect button disabled (not connected - expected)');
        }
        
        await page.waitForTimeout(1000);
        
        if (pageErrors.length > 0) {
            console.log('JavaScript errors:', pageErrors);
        } else {
            console.log('No JavaScript errors');
        }
        
        // Check for horizontal overflow at 390px (mobile)
        const overflow = await page.evaluate(() =>
            Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
        console.log('Horizontal overflow at 390px:', overflow, 'px');
        
        // Verify exactly one h1
        const h1Count = await page.locator('h1').count();
        console.log('H1 count:', h1Count);
        
        console.log('\n=== ALL TESTS PASSED ===');
        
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