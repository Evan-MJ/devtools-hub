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
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  
  // Upload the test file
  await page.setInputFiles('#wrFileInput', '/tmp/test-image.png');
  await page.waitForTimeout(3000);
  
  // Get the blob URL from the thumbnail
  const thumbSrc = await page.locator('.wr-file-thumb').first().getAttribute('src');
  console.log('Thumbnail src:', thumbSrc);
  
  // Try to fetch the blob URL in the page context
  const fetchResult = await page.evaluate(async (src) => {
    try {
      const resp = await fetch(src);
      const blob = await resp.blob();
      return { status: resp.status, ok: resp.ok, size: blob.size, type: blob.type };
    } catch (e) {
      return { error: e.message };
    }
  }, thumbSrc);
  console.log('Fetch result:', fetchResult);
  
  // Also try creating an image from the blob URL
  const imgResult = await page.evaluate(async (src) => {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.width, height: img.height, complete: img.complete });
      img.onerror = (e) => resolve({ error: 'Image load failed' });
      img.src = src;
    });
  }, thumbSrc);
  console.log('Image load result:', imgResult);
  
  console.log('JS errors:', errs);
  
} finally {
  await browser.close();
}
