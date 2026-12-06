import { chromium } from 'playwright';
import fs from 'fs';
import { createCanvas } from 'canvas';

const canvas = createCanvas(200, 200);
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#ffffff';
ctx.fillRect(0, 0, 200, 200);
ctx.fillStyle = '#000000';
ctx.font = '20px Arial';
ctx.fillText('TEST', 60, 100);
ctx.fillStyle = '#ff0000';
ctx.fillRect(150, 150, 40, 40);
const buffer = canvas.toBuffer('image/png');
fs.writeFileSync('/tmp/test-image.png', buffer);
console.log('Test image created:', buffer.length, 'bytes');

const browser = await chromium.launchPersistentContext('/tmp/playwright-chromium-profile', {
  executablePath: '/usr/bin/chromium-browser',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
});

try {
  const page = await browser.newPage();
  const errs = [];
  const networkErrors = [];
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  page.on('requestfailed', (request) => {
    networkErrors.push(request.url() + ' -> ' + (request.failure()?.errorText || 'unknown'));
  });
  
  const url = 'https://tools.scoreroute.com/tools/watermark-remover/?cb=' + Date.now();
  const resp = await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  
  console.log('Page loaded, status:', resp.status());
  
  // Upload the test image
  await page.setInputFiles('#wrFileInput', '/tmp/test-image.png');
  console.log('File uploaded');
  
  // Wait a bit for async handleFiles
  await page.waitForTimeout(5000);
  
  // Check for errors
  console.log('JS errors:', errs);
  console.log('Network errors:', networkErrors);
  
  // Check if controls are visible
  const controlsVisible = await page.locator('#wrControls.visible').count();
  console.log('Controls visible:', controlsVisible);
  
  // Check files list
  const filesListHtml = await page.locator('#wrFilesList').innerHTML();
  console.log('Files list HTML:', filesListHtml.substring(0, 500));
  
  // Check the files array in page
  const filesData = await page.evaluate(() => {
    // Check if handleFiles is defined and what it does
    return {
      filesListDisplay: window.getComputedStyle(document.getElementById('wrFilesList')).display,
      controlsDisplay: window.getComputedStyle(document.getElementById('wrControls')).display,
    };
  });
  console.log('Files data:', filesData);
  
} finally {
  await browser.close();
}
