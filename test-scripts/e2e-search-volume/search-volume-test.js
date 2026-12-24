#!/usr/bin/env node
// Playwright test for Search Volume Tool

const { chromium } = require('playwright');

const BASE_URL = 'https://tools.scoreroute.com';
const TOOL_URL = `${BASE_URL}/tools/search-volume/`;

async function main() {
    let browser, page;
    
    try {
        // Launch browser
        browser = await chromium.launch({ headless: true });
        context = await browser.newContext();
        page = await context.newPage();
        
        // Navigate to the tool
        await page.goto(TOOL_URL);
        
        // Wait for the page to load
        await page.waitForLoadState('networkidle');
        
        // Check that the page loaded successfully
        const title = await page.title();
        if (!title.includes('Search Volume Tool')) {
            throw new Error('Page title does not match expected title');
        }
        
        // Check for JavaScript errors
        const jsErrors = await page.evaluate(() => {
            const errors = [];
            const logs = [];
            
            window.addEventListener('error', (e) => {
                logs.push(e.message);
                errors.push(e);
            });
            
            window.addEventListener('unhandledrejection', (e) => {
                logs.push(e.reason);
                errors.push(e.reason);
            });
            
            return { errors, logs };
        });
        
        if (jsErrors.errors.length > 0) {
            throw new Error(`JavaScript errors detected: ${jsErrors.errors.length}`);
        }
        
        // Test the search functionality
        await page.fill('#keyword-input', 'test');
        await page.click('#search-btn');
        
        // Wait for results to load
        await page.waitForSelector('.result-card', { state: 'visible' });
        
        // Check that results are displayed
        const resultTitle = await page.textContent('#keyword-title');
        if (!resultTitle) {
            throw new Error('No results found');
        }
        
        console.log('Search Volume Tool test passed!');
        
    } catch (error) {
        console.error('Test failed:', error.message);
        throw error;
    } finally {
        await page.close();
        await context.close();
        await browser.close();
    }
}

main();
