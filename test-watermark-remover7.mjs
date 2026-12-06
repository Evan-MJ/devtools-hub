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
  
  // Upload the test image
  await page.setInputFiles('#wrFileInput', '/tmp/test-image.png');
  
  // Wait a bit
  await page.waitForTimeout(3000);
  
  // Check errors
  console.log('JS errors:', errs);
  
  // Check what's in the files array
  const filesState = await page.evaluate(() => {
    // We can't directly access the IIFE's variables, but we can check the DOM
    const filesList = document.getElementById('wrFilesList');
    const controls = document.getElementById('wrControls');
    return {
      filesListHTML: filesList.innerHTML,
      controlsClass: controls.className,
    };
  });
  console.log('Files list HTML:', filesState.filesListHTML);
  console.log('Controls class:', filesState.controlsClass);
  
  // Try to manually call handleFiles via console
  const result = await page.evaluate(() => {
    const fileInput = document.getElementById('wrFileInput');
    console.log('File input files:', fileInput.files.length);
    if (fileInput.files.length > 0) {
      const f = fileInput.files[0];
      console.log('File:', f.name, f.size, f.type);
      console.log('File is Blob:', f instanceof Blob);
      // Try to create object URL
      try {
        const url = URL.createObjectURL(f);
        console.log('Object URL created:', url);
        // Try to fetch it
        fetch(url).then(r => console.log('Fetch result:', r.status, r.ok)).catch(e => console.log('Fetch error:', e.message));
      } catch (e) {
        console.log('CreateObjectURL error:', e.message);
      }
    }
  });
  
} finally {
  await browser.close();
}
