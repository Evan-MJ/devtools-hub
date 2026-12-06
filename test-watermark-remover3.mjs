import { chromium } from 'playwright';
import fs from 'fs';
import { createCanvas } from 'canvas';

// Create a proper test image (100x100 PNG with some content)
const canvas = createCanvas(200, 200);
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#ffffff';
ctx.fillRect(0, 0, 200, 200);
ctx.fillStyle = '#000000';
ctx.font = '20px Arial';
ctx.fillText('TEST', 60, 100);
ctx.fillStyle = '#ff0000';
ctx.fillRect(150, 150, 40, 40); // "watermark" in corner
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
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  
  const url = 'https://tools.scoreroute.com/tools/watermark-remover/?cb=' + Date.now();
  const resp = await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  
  console.log('Page loaded, status:', resp.status());
  
  // Upload the test image
  await page.setInputFiles('#wrFileInput', '/tmp/test-image.png');
  console.log('File uploaded');
  
  // Wait for controls to appear
  await page.waitForSelector('#wrControls.visible', { timeout: 10000 });
  console.log('Controls visible');
  
  // Wait for file to appear in list
  await page.waitForSelector('#wrFilesList .wr-file-item', { timeout: 10000 });
  console.log('File in list');
  
  // Click on the file to show it on canvas
  await page.click('#wrFilesList .wr-file-item');
  console.log('File clicked');
  
  // Wait a bit for onload
  await page.waitForTimeout(3000);
  
  // Check what's visible
  const canvasWrapVisible = await page.locator('#wrCanvasWrap.visible').count();
  const canvasWrapExists = await page.locator('#wrCanvasWrap').count();
  console.log('Canvas wrap visible:', canvasWrapVisible);
  console.log('Canvas wrap exists:', canvasWrapExists);
  
  // Check file status
  const fileStatus = await page.locator('#wrFilesList .wr-file-status').innerText();
  console.log('File status:', fileStatus);
  
  // Check for any errors in console
  console.log('JS errors so far:', errs);
  
  // Check the image element
  const imgSrc = await page.locator('#wrOriginalImg').getAttribute('src');
  console.log('Image src:', imgSrc);
  
  const imgComplete = await page.evaluate(() => document.getElementById('wrOriginalImg').complete);
  console.log('Image complete:', imgComplete);
  
  const imgNaturalWidth = await page.evaluate(() => document.getElementById('wrOriginalImg').naturalWidth);
  console.log('Image naturalWidth:', imgNaturalWidth);
  
} finally {
  await browser.close();
}
