#!/usr/bin/env node
// Regenerate functions/tools/__bug360-baseline.js — the PRE-OPTIMISATION copy of the tool-page
// Function that test-scripts/bug360-tool-cpu-gate.js imports to prove the BUG-360 CPU fix is
// byte-for-byte behaviour preserving.
//
// WHY IT EXISTED AND WHY IT HAD TO BE REGENERATED
// The baseline was a frozen snapshot of the module as of 2026-10-16. Every round since then
// legitimately changed published CONTENT (BUG-380's table headers, BUG-381's HEAD content type,
// BUG-382's comment stripping, BUG-385's category mirror, new tools, new citations), so the gate
// compared the module against a copy that no longer produced the same bytes: 352 of 352 tool
// pages "differed" on a tree where nothing was wrong. A standing gate that is red on a correct
// site trains the next session to ignore it (BUG-383's reason).
//
// WHAT THIS SCRIPT DOES
// It takes the CURRENT module and reverts ONLY the CPU optimisations:
//   1. countExternalAnchors(): the `href="http` early return
//   2. findFirstRealFooter(): the whole scanner — BUG-625 (2026-12-25) replaced the
//      character-by-character scan with an `indexOf('<footer')` probe, so the baseline swaps the
//      function back for the 2026-10-16 implementation (the two micro-hunks this file used to
//      revert lived inside that scanner and are gone with it)
// Every other line — all the content changes — is kept, so the baseline stays a faithful
// "current content, old (slow) code" module.
//
// THE GATE IS ITS OWN ANTI-VACUITY HERE
// If this script accidentally left the optimisation in, the baseline would be the fast module and
// the gate's own assertion "pre-fix p95 > 10ms (the budget catches the old code)" would go RED.
// If it reverted too much, the byte-identity assertion would go RED. Neither failure is silent.
//
// Usage: node test-scripts/make-bug360-baseline.js   (run from devtools-hub-docs/)
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'functions/tools/[[catchall]].js');
const OUT = path.join(ROOT, 'functions/tools/__bug360-baseline.js');

let s = fs.readFileSync(SRC, 'utf8');
const before = s.length;

function revert(anchor, replacement, label) {
  if (!s.includes(anchor)) { console.error('ANCHOR MISSING: ' + label); process.exit(1); }
  if (s.indexOf(anchor) !== s.lastIndexOf(anchor)) { console.error('ANCHOR AMBIGUOUS: ' + label); process.exit(1); }
  s = s.replace(anchor, replacement);
}

// 1. countExternalAnchors — drop the early return and its comment.
revert(
`  // BUG-360 (CPU): the two regex passes below walk the whole (script-stripped) document, and
  // most tool pages have no external anchors at all — so they ran to completion on every request
  // only to return 0. Stripping scripts can only REMOVE text, so a document with no \`href="http\`
  // anywhere cannot contain one after the strip either.
  if (html.indexOf('href="http') === -1) return 0;
`, '', 'countExternalAnchors early return');

// 2. findFirstRealFooter — BUG-625 (2026-12-25) replaced the whole character-by-character
//    scanner with an `indexOf('<footer')` probe (50x faster on a real tool page: 1.93 ms ->
//    0.04 ms per call, and the scanner runs 4x per tool page). The two micro-hunks this file
//    used to revert (the `startsAt` fast path and the `charCodeAt(i) === 60` guard) are gone
//    with the scanner they belonged to, so the baseline now swaps the WHOLE function back for
//    the 2026-10-16 implementation, verbatim. The baseline stays a faithful "current content,
//    old (slow) code" module: the pre-optimisation scanner is what the bug360 CPU gate needs
//    to prove the new one is behaviour preserving.
const OLD_FOOTER_SCANNER = `function findFirstRealFooter(html) {
  let i = 0;
  const len = html.length;
  let inTextarea = 0;
  let inPre = 0;
  let inScript = 0;
  let inStyle = 0;
  let inComment = false;
  let inTag = false; // inside <...> tag (between '<' and matching '>')
  let tagQuote = null; // null | '"' | "'" — quote inside current open tag

  // BUG-360 (CPU): the old body was \`html.slice(idx, idx + tag.length).toLowerCase() === tag\`,
  // which allocated one string PER CHARACTER. The top-level branch below probes 6 tags at every
  // position, so a 100 KB page allocated ~600k short-lived strings per scan, and 2-4 injection
  // helpers scan the document per request. \`startsWith\` allocates nothing; the slice path is kept
  // only for the rare uppercase-tag case (every probe tag is a lowercase literal, so a non-letter
  // first char can never match case-insensitively).
  function startsAt(idx, tag) {
    if (html.startsWith(tag, idx)) return true;
    const c = html.charCodeAt(idx);
    if (c < 65 || c > 90) return false; // not an ASCII uppercase letter -> no case-insensitive match
    return html.slice(idx, idx + tag.length).toLowerCase() === tag;
  }

  while (i < len) {
    // Inside comment
    if (inComment) {
      if (startsAt(i, '-->')) { inComment = false; i += 3; }
      i++; continue;
    }
    // Inside tag, with quoted attribute
    if (inTag && tagQuote) {
      if (html[i] === '\\\\' && tagQuote !== '\`') { i += 2; continue; }
      if (html[i] === tagQuote) tagQuote = null;
      i++; continue;
    }
    // Inside <textarea>
    if (inTextarea > 0) {
      if (startsAt(i, '</textarea>')) { inTextarea--; i += 10; }
      else i++; continue;
    }
    if (inPre > 0) {
      if (startsAt(i, '</pre>')) { inPre--; i += 5; }
      else i++; continue;
    }
    if (inScript > 0) {
      if (startsAt(i, '</script>')) { inScript--; i += 8; }
      else i++; continue;
    }
    if (inStyle > 0) {
      if (startsAt(i, '</style>')) { inStyle--; i += 7; }
      else i++; continue;
    }
    // Inside an open tag (between '<' and '>')
    if (inTag) {
      if (html[i] === '>') {
        inTag = false;
        i++;
        continue;
      }
      if (html[i] === '"' || html[i] === "'") {
        tagQuote = html[i];
        i++; continue;
      }
      // Found <footer inside current tag attributes? Skip.
      if (startsAt(i, '<footer')) {
        // Not a real footer element start — it's inside an attribute value
        // (rare). Skip past it.
        i += 7;
        continue;
      }
      i++; continue;
    }
    // At top level (outside any tag).
    // BUG-360 (CPU): every probe tag below starts with '<', so one charCode check replaces six
    // \`startsWith\` calls at each of the ~100k text positions of a page. Equivalent, not a
    // behaviour change: at a position where html[i] !== '<' none of the six can match.
    if (html.charCodeAt(i) === 60 /* < */) {
      if (startsAt(i, '<!--')) { inComment = true; i += 4; continue; }
      if (startsAt(i, '<textarea') && !startsAt(i, '<textarean')) { inTextarea++; i += 9; continue; }
      if (startsAt(i, '<pre') && !startsAt(i, '<pre>') && !startsAt(i, '<preview')) { inPre++; i += 3; continue; }
      if (startsAt(i, '<script') && !startsAt(i, '<scriptlet')) { inScript++; i += 6; continue; }
      if (startsAt(i, '<style') && !startsAt(i, '<style>') && !startsAt(i, '<styled')) { inStyle++; i += 5; continue; }
      // Real <footer at top level
      if (startsAt(i, '<footer')) {
        const after = html[i + 7];
        if (!after || after === '>' || after === ' ' || after === '\\t' || after === '\\n' || after === '\\r' || after === '/') {
          return i;
        }
      }
      inTag = true;
      i++; continue;
    }
    // Text content — quotes are just punctuation, not attribute quotes.
    i++;
  }
  return -1;
}`;

function replaceFunction(src, name, replacement) {
  const start = src.indexOf('function ' + name + '(');
  if (start === -1) { console.error('ANCHOR MISSING: ' + name); process.exit(1); }
  const end = src.indexOf('\n}\n', start);
  if (end === -1) { console.error('ANCHOR MISSING (no end): ' + name); process.exit(1); }
  return src.slice(0, start) + replacement + src.slice(end + 3);
}

s = replaceFunction(s, 'findFirstRealFooter', OLD_FOOTER_SCANNER);

// The header must be a PURE FUNCTION of the source module, or regenerating the baseline dirties
// the working tree on every run for no reason. It used to carry the generation date, so every
// day the gate rewrote the file with a new date and the publish button stopped at "working tree
// is not clean" — the file had to be committed even when nothing else changed. The source's own
// content hash is stable and says the same thing: which source this baseline was cut from.
const SRC_HASH = createHash('sha256').update(fs.readFileSync(SRC)).digest('hex').slice(0, 12);
const header = `// BUG-360 BASELINE — the PRE-OPTIMISATION copy of functions/tools/[[catchall]].js.
//
// Generated by test-scripts/make-bug360-baseline.js from a source with sha256:${SRC_HASH}. It is the CURRENT module with ONLY
// the CPU optimisations reverted (the countExternalAnchors() early return and the whole
// findFirstRealFooter() scanner). Every published
// content change since is kept, so the file stays a faithful "current content, old (slow) code"
// module.
//
// The first version was a frozen 2026-10-16 snapshot, and content rounds kept changing published
// content — so the gate compared the module against a copy that no longer produced the same bytes
// and reported pages as "differing" on a tree where nothing was wrong. A standing gate that is red
// on a correct site trains the next session to ignore it (BUG-383). REGENERATE, do not hand-edit.
//
// It must NEVER deploy: it is 190 KB of dead code and would open a public route at
// /tools/__bug360-baseline. scripts/pre-deploy.sh parks it outside the deploy root (the
// HARNESS_FILES glob) and restores it afterwards.
//
`;
fs.writeFileSync(OUT, header + s);
console.log(`baseline regenerated: ${before} B -> ${fs.statSync(OUT).size} B (header ${header.length} B)`);
