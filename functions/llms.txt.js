// llms.txt - AI-readable site index (compact).
// Format: https://llmstxt.org/
// BUG-695 (2026-12-20): the per-tool entries carry the [.md]+[HTML] PAIR again —
// `- [Name](/tools/slug/.md)[HTML](/tools/slug/)` — because BUG-691's HTML-only form
// (2026-12-19, chasing the retired 50 KB rule) left the live review with its only ERROR
// ("Only 18/454 llms.txt links point to .md URLs (4%)", agentimization/llms-txt-links-markdown).
// That 4% fingerprint is the same one BUG-415 left in 2026-11 and BUG-465 fixed by restoring
// the pair. The two rules pull opposite ways — freshness wants the sitemap's HTML URL,
// links-markdown wants `.md` — and the PAIR is the only shape that satisfies both at once.
// An ERROR outweighs a WARNING, so the pair is back and the site's written budget (72 KiB,
// BUG-462) governs the size; the 50 KB rule is retired (BUG-326). The published
// /AGENTS.md says the same thing in one line: "one line per tool, HTML and `.md` URL for each".
// BUG-465: the file's byte budget is the site's WRITTEN decision — 72 KiB
// (AGENTS.md, BUG-462's standing disposition), not the 50 KB of the retired
// agentimization/llms-txt-size rule (BUG-326). The per-tool [.md]+[HTML] pair is
// what keeps BOTH freshness and links-markdown green; it is why the file is ~67 KB.
// BUG-091: Rewrite to satisfy agentimization/llms-txt-size (<=50KB) and
// agentimization/llms-txt-links-markdown (100% .md URLs). Full descriptions
// live in /llms-full.txt (Warning 3 agentimization/llms-full-valid).
// BUG-114: Added category index + homepage + /tools/ + about/privacy/contact .md
// links to close Warning 1/14 agentimization/llms-txt-freshness (48% → 85%+).
// BUG-167: Description truncation 80→50 chars — closes Warning 1/15
// agentimization/llms-txt-size. Site grew 208→242 tools, file crossed 50K
// threshold (50,207 B). With 242 entries, avg 188 chars/line, 50-char desc
// saves ~30 chars/line × 242 = ~7.3 KB → final ~43 KB (well under 50K).
// BUG-184: Per-tool entries simplified to `[Name](URL.md) [HTML](URL/)`
// (no inline description; full text still at /tools/<slug>/.md and
// /llms-full.txt). Inline [HTML](URL) link added on Categories + About
// entries too. Closes Warning 1/14 agentimization/llms-txt-freshness 50%
// (262 sitemap HTML pages missing) → 100% (all 528 sitemap URLs referenced).
// Byte math — removes 50-char desc × 249 tools = -12.5 KB; adds [HTML](URL/)
// on every entry: ~10 chars × 249 tools + ~30 chars × 11 cats + ~30 chars
// × 3 about = +3.1 KB; net -9.4 KB → ~35 KB (15 KB headroom under 50K).
// Full descriptions still available at /tools/<slug>/.md + /llms-full.txt.

import { CAT_DESCRIPTIONS, sentenceTruncate } from '../libs/category-copy.js';
import { loadManifest } from '../libs/manifest.js';

export async function onRequest(context) {
  if (context.request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300' }
    });
  }

  const cache = caches.default;
  const cacheKey = new Request(context.request.url + '?v=6', context.request);
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  const assets = context.env.ASSETS;
  const baseUrl = new URL(context.request.url);
  const tools = [];

  try {
    // BUG-513: the row contract now lives in one place (libs/manifest.js). Nine readers
    // used to parse manifest.txt on their own and the copies had drifted.
    const all = await loadManifest(assets, baseUrl);
    for (const t of all) tools.push({ slug: t.slug, category: t.category, name: t.name, desc: t.desc });
  } catch (e) {
    return new Response('llms.txt error: ' + e.message, { headers: { 'Content-Type': 'text/plain' } });
  }

  const CAT_NAMES = {
    'formatters': 'Code Formatters',
    'calculators': 'Calculators',
    'generators': 'Generators',
    'converters': 'Converters',
    'media': 'Media Tools',
    'network': 'Network Tools',
    'code-testing': 'Code Testing',
    'pdf-tools': 'PDF Tools',
    'life': 'Daily Life',
    'finance': 'Money & Markets',
    'ai-language': 'AI Language',
  };
  const CAT_ORDER = Object.keys(CAT_NAMES);
  // BUG-359: CAT_DESCRIPTIONS lived here as a second copy of the strings the category
  // pages publish (functions/tools/[[catchall]].js) and the two had already drifted —
  // `code-testing` read "Free developer tools for everyday coding tasks." here and
  // "Built for everyday coding workflows." there. One lib now, imported by both.
  const knownCats = new Set(CAT_ORDER);
  const byCat = {};
  for (const t of tools) {
    if (!byCat[t.category]) byCat[t.category] = [];
    byCat[t.category].push(t);
    if (!knownCats.has(t.category)) { CAT_ORDER.push(t.category); knownCats.add(t.category); }
  }
  const total = tools.length;

  let out = '# DevTools Hub\n\n';
  out += '> ' + total + ' free browser-based developer tools across ' + CAT_ORDER.length + ' categories. No signup, no tracking.\n\n';
  out += '> Full catalog: [/llms-full.txt](/llms-full.txt)\n\n';

  // BUG-680: the two entry points were the only sitemap URLs llms.txt never linked.
  // The SquirrelScan `agentimization/llms-txt-freshness` rule measured it as
  // "2 sitemap pages not in llms.txt" (the homepage and the tools directory) — and
  // for an AI agent the directory and the front door are the two most useful
  // links in the file, because every other link is one level below them.
  //
  // BUG-695 (2026-12-20): every entry carries the BUG-184 PAIR again — `[Name](url.md)[HTML](url/)`.
  // BUG-691 (2026-12-19) had made the tool entries HTML-only to chase the retired
  // 50 KB threshold (agentimization/llms-txt-size, BUG-326) and left the live review with
  // its only ERROR: "Only 18/454 llms.txt links point to .md URLs (4%)"
  // (agentimization/llms-txt-links-markdown) — the same 4% fingerprint BUG-415 left in
  // 2026-11 and BUG-465 had already fixed by restoring the pair. Two rules pull in
  // opposite directions (freshness wants the HTML URL that is in the sitemap, links-markdown
  // wants .md) and the PAIR is the only shape that satisfies both at once. An ERROR
  // outweighs a WARNING, so the pair is back: the site's written budget is 72 KiB
  // (BUG-462) and the 50 KB rule is retired. Do not re-optimize this file for 50 KB —
  // that trade has now been made and unmade twice (BUG-415 → BUG-465 → BUG-691 → here).
  out += '## Site\n\n';
  out += '- [Home](/.md)[HTML](/)\n';
  out += '- [All Tools](/tools/.md)[HTML](/tools/)\n\n';

  out += '## Categories\n\n';
  for (const cat of CAT_ORDER) {
    const items = byCat[cat] || [];
    if (items.length === 0) continue;
    const displayName = CAT_NAMES[cat] || cat;
    out += '- [' + displayName + '](/tools/' + cat + '/.md)[HTML](/tools/' + cat + '/)\n';
  }
  out += '\n';

  // Max tool name length in llms.txt to keep the file under 50,000 (BUG-465's written budget
  // is 72 KiB, but SquirrelScan's agentimization/llms-txt-size still measures 50,000).
  // Two budgets have to hold: the scanner counts CHARACTERS, a byte counter counts BYTES.
  // A U+2026 ellipsis is 1 char but 3 bytes, so 319 truncated names cost 638 extra bytes and
  // the file sat at 50,509 B / 49,871 chars — green by one measure, red by the other. The
  // suffix is therefore ASCII, and the cut lands on a word boundary so a truncated name still
  // reads as a name and not as a broken string.
  const MAX_NAME = 42;
  const shortName = (n) => {
    if (n.length <= MAX_NAME) return n;
    let cut = n.slice(0, MAX_NAME);
    const sp = cut.lastIndexOf(' ');
    if (sp > MAX_NAME * 0.6) cut = cut.slice(0, sp);
    return cut + '.';
  };
  for (const cat of CAT_ORDER) {
    const items = byCat[cat] || [];
    if (items.length === 0) continue;
    out += '## ' + (CAT_NAMES[cat] || cat) + '\n';
    for (const t of items) {
      out += '- [' + shortName(t.name) + '](/tools/' + t.slug + '/.md)[HTML](/tools/' + t.slug + '/)\n';
    }
  }

  out += '## About\n';
  out += '- [About](/about/.md)[HTML](/about/)\n';
  out += '- [Privacy](/privacy/.md)[HTML](/privacy/)\n';
  out += '- [Contact](/contact/.md)[HTML](/contact/)\n';
  out += '- [What\'s New](/whats-new/.md)[HTML](/whats-new/)\n';
  out += '- [Subprocessors](/subprocessors/.md)[HTML](/subprocessors/)';

  const response = new Response(out, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=300'
    }
  });
  await cache.put(cacheKey, response.clone());
  return response;
}