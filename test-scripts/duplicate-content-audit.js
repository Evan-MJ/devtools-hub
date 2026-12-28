#!/usr/bin/env node
/**
 * Duplicate-content check across every shipped tool page.
 *
 * WHY: Google's "scaled content abuse" policy (the spam policy behind the 2025-2026 spam
 * updates) targets "many pages generated for the primary purpose of manipulating search
 * rankings" and "pages that make little or no sense to a reader but contain search keywords".
 * A 441-page tool site is exactly the shape that policy is written for, so the claim that
 * these pages are not scaled content has to be measured, not asserted.
 *
 * METHOD: strip every tool page down to its visible prose (no <script>, no <style>, no
 * attributes), then compare each page against every other page on three axes:
 *   1. exact duplicate body text (identical pages)
 *   2. shared sentence ratio - the fraction of a page's sentences that also appear on the
 *      other page. Catches "the same page with the tool name swapped".
 *   3. a "template fingerprint" - the sequence of heading texts with the tool name removed.
 *      Catches "the same skeleton with different content".
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'tools');
const files = fs.readdirSync(ROOT).filter((d) => {
  try { return fs.statSync(path.join(ROOT, d)).isDirectory() && fs.existsSync(path.join(ROOT, d, 'index.html')); } catch (e) { return false; }
});

function visibleText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function sentences(t) {
  return t.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 25);
}

function fingerprint(html, name) {
  const heads = [...html.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi)]
    .map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
    .map((h) => h.split(name).join('<NAME>').toLowerCase());
  return heads.join('|');
}

const pages = files.map((slug) => {
  const html = fs.readFileSync(path.join(ROOT, slug, 'index.html'), 'utf8');
  const text = visibleText(html);
  return {
    slug,
    text,
    sentences: new Set(sentences(text)),
    words: text.split(/\s+/).length,
    fp: fingerprint(html, slug),
  };
});

console.log('pages scanned: ' + pages.length);

// 1. exact duplicate bodies
const byText = new Map();
for (const p of pages) {
  const k = p.text.slice(0, 4000);
  if (!byText.has(k)) byText.set(k, []);
  byText.get(k).push(p.slug);
}
const exact = [...byText.entries()].filter(([, v]) => v.length > 1);
console.log('\n1. exact duplicate bodies (>4000 chars of prose identical): ' + exact.length);
exact.slice(0, 10).forEach(([, v]) => console.log('   ' + v.join(' == ')));

// 2. shared sentence ratio
let worst = [];
for (let i = 0; i < pages.length; i++) {
  for (let j = i + 1; j < pages.length; j++) {
    const a = pages[i].sentences, b = pages[j].sentences;
    if (!a.size || !b.size) continue;
    let shared = 0;
    for (const s of a) if (b.has(s)) shared++;
    const ratio = shared / a.size;
    if (ratio > 0.5) worst.push({ a: pages[i].slug, b: pages[j].slug, ratio, shared, total: a.size });
  }
}
worst.sort((x, y) => y.ratio - x.ratio);
console.log('\n2. page pairs sharing more than 50% of one page\'s sentences: ' + worst.length);
worst.slice(0, 10).forEach((w) => console.log('   ' + w.a + ' <-> ' + w.b + '  ' + (w.ratio * 100).toFixed(0) + '% (' + w.shared + '/' + w.total + ' sentences)'));

// 3. identical heading skeleton
const byFp = new Map();
for (const p of pages) {
  if (!p.fp) continue;
  if (!byFp.has(p.fp)) byFp.set(p.fp, []);
  byFp.get(p.fp).push(p.slug);
}
const sameFp = [...byFp.entries()].filter(([, v]) => v.length > 1).sort((x, y) => y[1].length - x[1].length);
console.log('\n3. pages sharing an identical heading skeleton: ' + sameFp.length + ' group(s)');
sameFp.slice(0, 8).forEach(([fp, v]) => console.log('   ' + v.length + ' pages: ' + v.slice(0, 6).join(', ') + (v.length > 6 ? ' ...' : '')));

// 4. prose volume per page - a thin page is the other half of the scaled-content policy
const thin = pages.filter((p) => p.words < 250).sort((a, b) => a.words - b.words);
console.log('\n4. pages with fewer than 250 visible words: ' + thin.length);
thin.slice(0, 15).forEach((p) => console.log('   ' + p.slug + '  ' + p.words + ' words'));
const med = pages.map((p) => p.words).sort((a, b) => a - b)[Math.floor(pages.length / 2)];
console.log('   median visible words per page: ' + med);
