process.env.TMPDIR = '/tmp';
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const PORT = 8791;
const URL = `http://127.0.0.1:${PORT}/tools/certificate-maker/`;
const TMP = `/tmp/certificate-maker-pw-${Date.now()}`;
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function header(file, n) {
  return fs.readFileSync(file).subarray(0, n);
}
function pngDims(file) {
  const b = fs.readFileSync(file);
  assert.strictEqual(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG magic');
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

async function main() {
  fs.mkdirSync(TMP, { recursive: true });
  const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1', '--directory', path.join(ROOT, 'dist')], { stdio: 'ignore' });
  let browser;
  try {
    await new Promise((r) => setTimeout(r, 900));
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
    });
    const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

    const resp = await page.goto(URL, { waitUntil: 'load', timeout: 30000 });
    assert.strictEqual(resp.status(), 200, 'HTTP 200');
    await page.waitForFunction(() => typeof window.jspdf !== 'undefined' && typeof window.JSZip !== 'undefined' && typeof window.qrcode === 'function', null, { timeout: 30000 });
    await page.waitForSelector('#cm-canvas');

    const title = await page.title();
    assert.ok(title.includes('Certificate Maker'), 'title contains Certificate Maker');
    assert.strictEqual(await page.locator('h1').count(), 1, 'single h1');
    const dims = () => page.evaluate(() => ({ w: document.getElementById('cm-canvas').width, h: document.getElementById('cm-canvas').height }));
    let d = await dims();
    assert.deepStrictEqual(d, { w: 3508, h: 2480 }, 'default A4 landscape dimensions');
    assert.strictEqual(await page.locator('#cm-templates .cm-tpl-card').count(), 6, '6 templates');
    assert.strictEqual(await page.locator('#cm-swatches .cm-swatch').count(), 8, '8 colors');
    assert.strictEqual(await page.locator('#cm-font option').count(), 7, '7 fonts');
    assert.strictEqual(await page.locator('#cm-size option').count(), 5, '5 sizes');

    const hash = () => page.evaluate(() => {
      const src = document.getElementById('cm-canvas');
      const c = document.createElement('canvas'); c.width = 64; c.height = 64;
      c.getContext('2d').drawImage(src, 0, 0, 64, 64);
      return c.toDataURL('image/png');
    });
    let h0 = await hash();
    await page.fill('#cm-name', 'Ada Lovelace');
    await page.fill('#cm-fortext', 'Completing the 2026 Analytical Engine Course');
    await page.fill('#cm-org', 'DevTools Academy');
    await page.fill('#cm-date', '2026-12-31');
    await page.fill('#cm-serial', 'CD-2026-0001');
    const h1 = await hash();
    assert.notStrictEqual(h1, h0, 'name edit redraws canvas');

    await page.click('.cm-tpl-card[data-tpl="modern"]');
    const h2 = await hash();
    assert.notStrictEqual(h2, h1, 'template change redraws canvas');
    await page.click('.cm-swatch[data-col="#7a2e2e"]');
    const h3 = await hash();
    assert.notStrictEqual(h3, h2, 'color change redraws canvas');
    await page.selectOption('#cm-font', 'Cinzel');
    await page.waitForTimeout(400);
    const h4 = await hash();
    assert.notStrictEqual(h4, h3, 'font change redraws canvas');

    await page.selectOption('#cm-size', '8x10');
    assert.deepStrictEqual(await dims(), { w: 3000, h: 2400 }, '8x10 landscape dimensions');
    await page.selectOption('#cm-orientation', 'portrait');
    assert.deepStrictEqual(await dims(), { w: 2400, h: 3000 }, '8x10 portrait dimensions');
    await page.selectOption('#cm-size', 'custom');
    await page.fill('#cm-custom-w', '200');
    await page.fill('#cm-custom-h', '150');
    assert.deepStrictEqual(await dims(), { w: 2362, h: 1772 }, 'custom 200x150mm dimensions');
    await page.selectOption('#cm-size', 'a4');
    await page.selectOption('#cm-orientation', 'landscape');
    assert.deepStrictEqual(await dims(), { w: 3508, h: 2480 }, 'back to A4 landscape');

    const pngBuf = Buffer.from(PNG_B64, 'base64');
    await page.setInputFiles('#cm-seal-file', { name: 'seal.png', mimeType: 'image/png', buffer: pngBuf });
    await page.waitForSelector('#cm-seal-clear', { state: 'visible' });
    const h5 = await hash();
    assert.notStrictEqual(h5, h4, 'seal upload redraws canvas');
    await page.setInputFiles('#cm-sig-issuer-file', { name: 'issuer.png', mimeType: 'image/png', buffer: pngBuf });
    await page.waitForSelector('#cm-sig-issuer-clear', { state: 'visible' });
    const h6 = await hash();
    assert.notStrictEqual(h6, h5, 'issuer signature upload redraws canvas');
    await page.setInputFiles('#cm-sig-witness-file', { name: 'witness.png', mimeType: 'image/png', buffer: pngBuf });
    await page.waitForSelector('#cm-sig-witness-clear', { state: 'visible' });
    const h7 = await hash();
    assert.notStrictEqual(h7, h6, 'witness signature upload redraws canvas');
    await page.check('#cm-qr');
    const h8 = await hash();
    assert.notStrictEqual(h8, h7, 'QR toggle redraws canvas');
    await page.uncheck('#cm-qr');
    const h9 = await hash();
    assert.strictEqual(h9, h7, 'QR uncheck restores previous canvas');

    async function download(selector, name) {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click(selector)]);
      const out = path.join(TMP, name);
      await dl.saveAs(out);
      return out;
    }
    const pngFile = await download('#cm-download-png', 'single.png');
    assert.deepStrictEqual(pngDims(pngFile), { w: 3508, h: 2480 }, 'downloaded PNG dimensions');
    assert.ok(fs.statSync(pngFile).size > 10000, 'PNG non-trivial size');
    const jpgFile = await download('#cm-download-jpg', 'single.jpg');
    assert.strictEqual(header(jpgFile, 2).toString('hex'), 'ffd8', 'JPG magic');
    assert.ok(fs.statSync(jpgFile).size > 10000, 'JPG non-trivial size');
    const pdfFile = await download('#cm-download-pdf', 'single.pdf');
    assert.strictEqual(header(pdfFile, 4).toString('ascii'), '%PDF', 'PDF magic');
    assert.ok(fs.statSync(pdfFile).size > 10000, 'PDF non-trivial size');

    const csv = 'name,course,date,serial\nAda Lovelace,Analytical Engine,2026-12-31,CERT-100\nGrace Hopper,Compilers,2026-12-31,\nAlan Turing,Computing,2026-12-30,\n';
    await page.setInputFiles('#cm-batch-file', { name: 'batch.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await page.waitForFunction(() => document.getElementById('cm-batch').value.includes('Grace Hopper'));
    assert.ok((await page.inputValue('#cm-batch')).includes('CERT-100'), 'CSV loaded into batch box');
    assert.ok((await page.locator('#cm-batch-info').innerText()).includes('3 rows'), 'batch info shows 3 rows');

    const batchPdf = await download('#cm-batch-pdf', 'batch.pdf');
    assert.strictEqual(header(batchPdf, 4).toString('ascii'), '%PDF', 'batch PDF magic');
    const batchBuf = fs.readFileSync(batchPdf);
    const pageObjs = (batchBuf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length;
    assert.ok(pageObjs >= 3, `batch PDF has 3 pages (found ${pageObjs})`);
    assert.ok(batchBuf.length > 20000, 'batch PDF non-trivial size');

    const batchZip = await download('#cm-batch-zip', 'batch.zip');
    const zipBuf = fs.readFileSync(batchZip);
    assert.strictEqual(zipBuf.subarray(0, 2).toString('ascii'), 'PK', 'ZIP magic');
    const zipEntries = (zipBuf.toString('latin1').match(/PK\x03\x04/g) || []).length;
    assert.ok(zipEntries >= 3, `ZIP has 3 PNG entries (found ${zipEntries})`);
    assert.ok(zipBuf.length > 20000, 'batch ZIP non-trivial size');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    assert.ok(overflow.sw <= overflow.iw + 1, `no horizontal overflow at 390px (scrollWidth=${overflow.sw}, innerWidth=${overflow.iw})`);

    assert.deepStrictEqual(pageErrors, [], 'zero JavaScript page errors');
    assert.deepStrictEqual(consoleErrors, [], 'zero console errors');

    console.log(JSON.stringify({
      ok: true,
      title,
      files: { singlePng: fs.statSync(pngFile).size, singleJpg: fs.statSync(jpgFile).size, singlePdf: fs.statSync(pdfFile).size, batchPdf: batchBuf.length, batchPdfPages: pageObjs, batchZip: zipBuf.length, batchZipEntries: zipEntries },
      mobileOverflow: overflow,
      pageErrors,
      consoleErrors
    }, null, 2));
  } finally {
    if (browser) await browser.close();
    server.kill('SIGTERM');
    fs.rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error('TEST FAILED:', e.stack || e); process.exit(1); });
