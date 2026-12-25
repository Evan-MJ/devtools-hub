#!/usr/bin/env node
/**
 * Production test for /tools/pdf-metadata-editor/ (DevTools Hub).
 *
 * Follows devtools-hub-docs/TOOL-TEST-REQUIREMENTS.md:
 *   1. tool analysis  2. test resources  3. step-by-step  4. cleanup
 *
 * Usage: node test-scripts/pdf-metadata-editor-prod-test.js [baseUrl]
 *        BASE_URL=https://tools.scoreroute.com node test-scripts/pdf-metadata-editor-prod-test.js
 */
const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = process.argv[2] || process.env.BASE_URL || 'https://tools.scoreroute.com';
const FIXTURES = process.env.PM_FIXTURES || '/tmp/pm-fixtures';
const TMP = path.join(os.tmpdir(), 'pm-playwright-' + process.pid);

const results = [];
function step(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ->  ' + detail : ''}`);
}

/** Parse a downloaded PDF with the pdf-lib instance the page already loaded. */
async function parseInPage(page, file) {
  const b64 = fs.readFileSync(file).toString('base64');
  return await page.evaluate(async (data) => {
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const doc = await window.PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    let xmp = false;
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      if (obj instanceof window.PDFLib.PDFRawStream) {
        try { if (String.fromCharCode.apply(null, obj.getContents()).indexOf('xmpmeta') !== -1) xmp = true; } catch (e) { /* ignore */ }
      }
    }
    return {
      title: doc.getTitle() || null,
      author: doc.getAuthor() || null,
      producer: doc.getProducer() || null,
      creator: doc.getCreator() || null,
      keywords: doc.getKeywords() || null,
      pages: doc.getPageCount(),
      xmpPresent: xmp,
    };
  }, b64);
}

(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

  try {
    const url = `${BASE}/tools/pdf-metadata-editor/`;
    console.log('Testing ' + url + '\n');

    // ---- A: page loads clean
    const resp = await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
    step('A. page answers 200', resp && resp.status() === 200, resp ? String(resp.status()) : 'no response');
    step('A. exactly one <h1>', await page.locator('h1').count() === 1);
    const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
    step('A. no horizontal overflow at 390px', overflow <= 2, overflow + 'px');
    step('A. pdf-lib loaded from CDN', await page.evaluate(() => !!(window.PDFLib && window.PDFLib.PDFDocument)));

    // ---- B: drop a file with metadata, the audit must grade it high
    await page.setInputFiles('#file-input', path.join(FIXTURES, 'with-metadata.pdf'));
    await page.waitForSelector('.pm-file', { timeout: 20000 });
    step('B. file card appears', await page.locator('.pm-file').count() === 1);
    await page.waitForSelector('#workspace:not([hidden])', { timeout: 20000 });
    step('B. workspace opened', await page.locator('#workspace:not([hidden])').count() === 1);

    const badge = (await page.locator('.pm-file .pm-badge').first().innerText()).trim().toLowerCase();
    step('B. exposure badge is "high"', badge === 'high', badge);

    const findings = await page.locator('#findings .pm-finding').count();
    step('B. audit lists findings', findings >= 8, findings + ' findings');

    const findingText = await page.locator('#findings').innerText();
    step('B. author name detected', /Jane Doe/.test(findingText));
    step('B. XMP GPS flagged', /GPS/i.test(findingText));
    step('B. XMP city flagged', /Beijing/.test(findingText));
    step('B. custom key detected', /MyCustomKey/i.test(findingText));

    const titleVal = await page.inputValue('#f-title');
    const authorVal = await page.inputValue('#f-author');
    const prodVal = await page.inputValue('#f-producer');
    step('B. Info title read into the form', titleVal === 'Project Falcon - Q3 Draft FINAL v7', titleVal);
    step('B. Info author read into the form', authorVal === 'Jane Doe', authorVal);
    step('B. Info producer read into the form', prodVal === 'Acme PDF Suite 7.2', prodVal);

    const xmpRows = await page.locator('#xmp-rows tr').count();
    step('B. XMP properties listed', xmpRows >= 5, xmpRows + ' rows');
    const xmpText = await page.locator('#xmp-rows').innerText();
    step('B. XMP dc:title parsed', /dc:title/i.test(xmpText) && /Falcon/.test(xmpText));

    // ---- C: edit a field and save an edited copy
    await page.fill('#f-author', 'Release Team');
    await page.fill('#f-title', 'Q3 Report (published)');
    const dlEdited = page.waitForEvent('download', { timeout: 30000 });
    await page.click('#save-btn');
    const d1 = await dlEdited;
    const editedPath = path.join(TMP, 'edited.pdf');
    await d1.saveAs(editedPath);
    step('C. edited copy downloaded', fs.existsSync(editedPath) && fs.statSync(editedPath).size > 500, d1.suggestedFilename());
    const editedBytes = fs.readFileSync(editedPath);
    step('C. the properties dictionary is plain text in the output', /\/Author/.test(editedBytes.toString('latin1')));
    const parsedEdited = await parseInPage(page, editedPath);
    step('C. the edited PDF re-parses with the new author', parsedEdited.author === 'Release Team', String(parsedEdited.author));
    step('C. the edited PDF re-parses with the new title', parsedEdited.title === 'Q3 Report (published)', String(parsedEdited.title));
    step('C. the edited PDF still has its pages', parsedEdited.pages === 1, String(parsedEdited.pages));
    step('C. the edited PDF kept the XMP packet (keep mode)', parsedEdited.xmpPresent === true, String(parsedEdited.xmpPresent));
    step('C. the old author is gone from the edited PDF', parsedEdited.author !== 'Jane Doe', String(parsedEdited.author));

    // ---- D: strip all metadata
    const dlStrip = page.waitForEvent('download', { timeout: 30000 });
    await page.click('#strip-btn');
    const d2 = await dlStrip;
    const strippedPath = path.join(TMP, 'stripped.pdf');
    await d2.saveAs(strippedPath);
    step('D. stripped copy downloaded', fs.existsSync(strippedPath) && fs.statSync(strippedPath).size > 300, d2.suggestedFilename());
    const strippedBytes = fs.readFileSync(strippedPath);
    const strippedText = strippedBytes.toString('latin1');
    step('D. XMP packet removed from the file', !/xmpmeta/.test(strippedText));
    step('D. author gone from the file', !/Jane Doe/.test(strippedText));
    step('D. producer gone from the file', !/Acme PDF Suite/.test(strippedText));
    step('D. title gone from the file', !/Project Falcon/.test(strippedText));
    step('D. custom key gone from the file', !/MyCustomKey/.test(strippedText));

    // ---- E: the stripped file really has no metadata (re-load it in the page)
    await page.setInputFiles('#file-input', strippedPath);
    await page.waitForTimeout(1500);
    const cleanBadge = (await page.locator('.pm-file .pm-badge').last().innerText()).trim().toLowerCase();
    step('E. re-reading the stripped file reports "clean"', cleanBadge === 'clean', cleanBadge);
    const parsedStripped = await parseInPage(page, strippedPath);
    step('E. the stripped PDF re-parses with no author', !parsedStripped.author, String(parsedStripped.author));
    step('E. the stripped PDF re-parses with no title', !parsedStripped.title, String(parsedStripped.title));
    step('E. the stripped PDF re-parses with no producer', !parsedStripped.producer, String(parsedStripped.producer));
    step('E. the stripped PDF has no XMP packet', parsedStripped.xmpPresent === false, String(parsedStripped.xmpPresent));
    step('E. the stripped PDF still has its page', parsedStripped.pages === 1, String(parsedStripped.pages));

    // ---- F: a file with no metadata at all
    await page.setInputFiles('#file-input', path.join(FIXTURES, 'clean.pdf'));
    await page.waitForTimeout(1500);
    const cleanBadge2 = (await page.locator('.pm-file .pm-badge').last().innerText()).trim().toLowerCase();
    step('F. clean.pdf reports "clean"', cleanBadge2 === 'clean', cleanBadge2);

    // ---- G: a file that is not a PDF
    await page.setInputFiles('#file-input', path.join(FIXTURES, 'broken.pdf'));
    await page.waitForTimeout(1500);
    const alertText = await page.locator('#alert-area').innerText();
    step('G. unreadable file is reported in the alert', /could not be read|Unreadable/i.test(alertText), alertText.slice(0, 120));
    step('G. unreadable file shows the Unreadable card', /Unreadable/i.test(await page.locator('#file-list').innerText()));

    // ---- H: unicode survives a save
    await page.setInputFiles('#file-input', path.join(FIXTURES, 'unicode.pdf'));
    await page.waitForTimeout(1500);
    const uniTitle = await page.inputValue('#f-title');
    step('H. unicode title read correctly', /Vertraulich/.test(uniTitle), uniTitle);
    const dlUni = page.waitForEvent('download', { timeout: 30000 });
    await page.click('#save-btn');
    const d3 = await dlUni;
    const uniPath = path.join(TMP, 'unicode-out.pdf');
    await d3.saveAs(uniPath);
    const uniBytes = fs.readFileSync(uniPath);
    const parsedUni = await parseInPage(page, uniPath);
    step('H. the unicode PDF re-parses with the same title', parsedUni.title === uniTitle, String(parsedUni.title));

    // ---- I: the audit JSON export
    const dlAudit = page.waitForEvent('download', { timeout: 30000 });
    await page.click('#audit-btn');
    const d4 = await dlAudit;
    const auditPath = path.join(TMP, 'audit.json');
    await d4.saveAs(auditPath);
    let audit = null;
    try { audit = JSON.parse(fs.readFileSync(auditPath, 'utf8')); } catch (e) { /* reported below */ }
    step('I. audit JSON downloaded and parses', !!audit, d4.suggestedFilename());
    if (audit) {
      step('I. audit records the exposure grade', typeof audit.exposure === 'string' && audit.exposure.length > 0, String(audit.exposure));
      step('I. audit records the findings', Array.isArray(audit.findings) && audit.findings.length > 0, String((audit.findings || []).length));
      step('I. audit records the xmp properties', Array.isArray(audit.xmpProperties) && audit.xmpProperties.length > 0, String((audit.xmpProperties || []).length));
    }

    // ---- J: the tool is reachable from the site
    const home = await ctx.newPage();
    await home.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 });
    const homeLink = await home.locator('a[href="/tools/pdf-metadata-editor/"]').count();
    step('J. the homepage links to the new tool', homeLink > 0, homeLink + ' link(s)');
    const cat = await ctx.newPage();
    await cat.goto(BASE + '/tools/pdf-tools/', { waitUntil: 'networkidle', timeout: 60000 });
    const catLink = await cat.locator('a[href="/tools/pdf-metadata-editor/"]').count();
    step('J. the pdf-tools category page links to it', catLink > 0, catLink + ' link(s)');
    const catTitle = await cat.title();
    step('J. the category page lists it by name', /PDF Metadata Editor/i.test(await cat.content()), catTitle.slice(0, 60));
    await home.close();
    await cat.close();

    // ---- K: no JavaScript errors on the page during the whole run
    step('K. no JavaScript errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  } finally {
    for (const c of browser.contexts()) {
      for (const p of c.pages()) await p.close();
      await c.close();
    }
    await browser.close();
    fs.rmSync(TMP, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed');
  if (failed.length) {
    failed.forEach((f) => console.log('  ! ' + f.name + (f.detail ? ' — ' + f.detail : '')));
    process.exit(1);
  }
  console.log('green');
})().catch((e) => { console.error('CRASH: ' + (e && e.stack ? e.stack : e)); process.exit(1); });
