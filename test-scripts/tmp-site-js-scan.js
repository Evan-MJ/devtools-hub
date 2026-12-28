// Site-wide production scan: every tool page -> HTTP status + page errors + console errors.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'tools');
const slugs = fs.readdirSync(ROOT).filter((d) => {
  try { return fs.statSync(path.join(ROOT, d)).isDirectory() && fs.existsSync(path.join(ROOT, d, 'index.html')); } catch (e) { return false; }
});
const CONC = Number(process.env.CONC || 6);
const results = [];

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
  let i = 0;
  async function worker() {
    while (i < slugs.length) {
      const slug = slugs[i++];
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push('pageerror: ' + e.message.split('\n')[0]));
      page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().split('\n')[0].slice(0, 160)); });
      let status = null;
      try {
        const r = await page.goto(`https://tools.scoreroute.com/tools/${slug}/?cb=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 25000 });
        status = r ? r.status() : null;
      } catch (e) { errs.push('goto: ' + e.message.split('\n')[0]); }
      results.push({ slug, status, errs });
      await ctx.close();
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  await browser.close();

  const bad = results.filter((r) => r.status !== 200 || r.errs.length);
  console.log('scanned:', results.length, '| with problems:', bad.length);
  const byStatus = {};
  results.forEach((r) => { byStatus[r.status] = (byStatus[r.status] || 0) + 1; });
  console.log('status histogram:', JSON.stringify(byStatus));
  console.log('\npages with errors:');
  bad.sort((a, b) => a.slug.localeCompare(b.slug)).forEach((r) => {
    console.log(`  ${r.slug}  [${r.status}] ${r.errs.join(' | ')}`);
  });
  fs.writeFileSync('/tmp/opencode/site-scan.json', JSON.stringify(results, null, 1));
})();
