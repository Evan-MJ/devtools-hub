// Static scan: does an inline script reference an element id that the page does not contain?
// That class of bug throws `Cannot read properties of null (reading 'addEventListener')`
// at load time, which kills the rest of the script -> the tool's buttons do nothing.
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', 'tools');
const dirs = fs.readdirSync(ROOT).filter((d) => {
  try { return fs.statSync(path.join(ROOT, d)).isDirectory() && fs.existsSync(path.join(ROOT, d, 'index.html')); } catch (e) { return false; }
});
const problems = [];
for (const slug of dirs) {
  const html = fs.readFileSync(path.join(ROOT, slug, 'index.html'), 'utf8');
  const ids = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]));
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const code = scripts.join('\n');
  const refs = new Set();
  for (const m of code.matchAll(/getElementById\(\s*['"]([^'"]+)['"]/g)) refs.add(m[1]);
  for (const m of code.matchAll(/\$\(\s*['"]#([A-Za-z0-9_-]+)['"]/g)) refs.add(m[1]);
  const missing = [...refs].filter((id) => !ids.has(id));
  if (missing.length) problems.push({ slug, missing });
}
console.log('pages scanned:', dirs.length);
console.log('pages referencing a missing element id:', problems.length);
problems.forEach((p) => console.log('  ' + p.slug + '  ->  ' + p.missing.join(', ')));
