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
  
  // Wait for controls to appear
  await page.waitForSelector('#wrControls.visible', { timeout: 10000 });
  console.log('Controls visible');
  
  // Wait for file to appear in list
  await page.waitForSelector('#wrFilesList .wr-file-item', { timeout: 10000 });
  console.log('File in list');
  
  // Check the files array in the page
  const filesArray = await page.evaluate(() => {
    const items = document.querySelectorAll('#wrFilesList .wr-file-item');
    return Array.from(items).map((item, i) => ({
      index: i,
      name: item.querySelector('.wr-file-name')?.textContent,
      status: item.querySelector('.wr-file-status')?.textContent,
    }));
  });
  console.log('Files in list:', filesArray);
  
  // Click on the file to show it on canvas
  await page.click('#wrFilesList .wr-file-item');
  console.log('File clicked');
  
  // Wait a bit for onload
  await page.waitForTimeout(3000);
  
  // Check network errors
  console.log('Network errors:', networkErrors);
  
  // Check the image element
  const imgSrc = await page.locator('#wrOriginalImg').getAttribute('src');
  console.log('Image src:', imgSrc);
  
  const imgComplete = await page.evaluate(() => document.getElementById('wrOriginalImg').complete);
  console.log('Image complete:', imgComplete);
  
  const imgNaturalWidth = await page.evaluate(() => document.getElementById('wrOriginalImg').naturalWidth);
  console.log('Image naturalWidth:', imgNaturalWidth);
  
  const imgNaturalHeight = await page.evaluate(() => document.getElementById('wrOriginalImg').naturalHeight);
  console.log('Image naturalHeight:', imgNaturalHeight);
  
  // Check if the blob URL is valid by trying to fetch it
  const blobFetch = await page.evaluate(async (src) => {
    try {
      const resp = await fetch(src);
      return { status: resp.status, ok: resp.ok, type: resp.headers.get('content-type') };
    } catch (e) {
      return { error: e.message };
    }
  }, imgSrc);
  console.log('Blob fetch result:', blobFetch);
  
  // Check the files array in the page's JavaScript
  const jsFiles = await page.evaluate(() => {
    // Access the IIFE's files array - this won't work directly
    // But we can check if the file objects are valid
    return { 
      filesListInnerHTML: document.getElementById('wrFilesList').innerHTML.substring(0, 500)
    };
  });
  console.log('Files list HTML:', jsFiles.filesListInnerHTML);
  
  // Check JS errors
  console.log('JS errors:', errs);
  
} finally {
  await browser.close();
}
