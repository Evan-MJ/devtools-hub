// One hand-written blurb per category, published in two places:
//   functions/tools/[[catchall]].js — the category page's meta/og/twitter description
//                                     and the visible <p> + .md lead under it
//   functions/llms.txt.js           — the "## Categories" line in llms.txt
//
// BUG-359: this data lived as a const in BOTH functions, and the two copies had already
// drifted (`code-testing` read "Built for everyday coding workflows." in one and "Free
// developer tools for everyday coding tasks." in the other). Two published surfaces,
// two owners — the BUG-114 shape, fourth instance.
//
// The first sentence of each blurb is deliberately short. `sentenceTruncate()` cuts a
// blurb at its last sentence boundary inside a character budget, and the budget here is
// `155 - len(" Browse all N free online X.") - 1`, i.e. 111-117 chars depending on the
// category's tool count. A first sentence over the budget has no boundary to land on and
// degrades to a word cut — which is how `/tools/code-testing/` came to publish
// "... and typing. Built for." as its meta description for months (audit 2026-10-15
// named that one page; the class was all 11).

export const CAT_DESCRIPTIONS = {
  'formatters': 'Format, validate and beautify JSON, HTML, SQL, CSS, YAML and XML with exact error positions. Everything runs in your browser, so your code never leaves your device.',
  'calculators': 'Free online calculators for arithmetic, percentages, BMI, age, dates, tips and tiling. No signup, no ads, every result computed locally in your browser.',
  'generators': 'Generate passwords, QR codes, UUIDs, hashes, random numbers and citations in one click. Secure, deterministic and standards-compliant, with nothing sent to a server.',
  // BUG-361: the first sentence is the one that gets published, so its length IS the description's
  // length. These three were below 120 (media 114 / converters 119 / pdf-tools 111) and
  // `core/meta-description` warns under 120 — the audit named `/tools/converters/`, the class was
  // 3. Lengthened to 124 / 133 / 124; every verb below is a tool that actually exists in the
  // category (image-resizer, photo-editor, pdf-redactor, …).
  //
  // TWO ceilings, and the tighter one is llms.txt, not the category page. Each first sentence must
  // satisfy BOTH, or the surface with the smaller budget word-cuts it back into a fragment:
  //   - `155 - len(" Browse all N free online X.") - 1`  → functions/tools/[[catchall]].js
  //   - `100` flat                                     → functions/llms.txt.js sentenceTruncate(d, 100)
  // Lengthening `converters` to 107 passed the first check and failed the second: llms.txt came back
  // "Convert units, currencies, time zones, file formats and text encodings in one click, right"
  // — the exact BUG-359 fragment, one surface over. `100` is the binding constraint. Both bounds
  // are asserted by test-scripts/bug359-category-desc-gate.js, so neither can be broken by editing
  // a blurb again.
  'converters': 'Convert units, currencies, time zones, file formats and text encodings in a single click. Deterministic formulas run locally, with no server roundtrip.',
  'media': 'Compress, convert, crop, resize, transcribe and edit images, video and audio files in seconds. Browser-based processing means no upload and 100% private.',
  'network': 'Diagnose DNS, WHOIS, SSL, IP, email, proxies and internet speed from your browser. Every lookup runs client-side against live public endpoints.',
  'code-testing': 'Test regex patterns, JWT tokens, grammar, text diffs, math and typing speed. Built for everyday coding workflows, with instant feedback.',
  'pdf-tools': 'Merge, split, compress, sign, redact and convert PDF files without ever uploading them. Browser-based processing means your documents never leave your device.',
  'life': 'Everyday utilities for weather, world clock, stopwatch, timer, holidays and astronomy. Real planetary and local-time data, no signup, no ads.',
  'finance': 'Live stock, crypto, gold and currency prices plus loan and mortgage calculators. Real-time market data refreshed while you read the page.',
  'ai-language': 'Translate, paraphrase, detect AI-written text, cite sources and build resumes with AI. Multi-model fallback keeps every tool answering.'
};

// The plural NOUN PHRASE each category's meta description ends on. It was
// `displayName.toLowerCase()`, which is a *label*, not a noun phrase, and the last sentence
// is the one BUG-352's fragment rule judges — so 5 of 11 published
// "Browse all N free online money & markets.", "… daily life.", "… ai language.",
// "… code testing." An ampersand and a bare adjective are exactly the mid-sentence cuts
// sentenceTruncate() exists to prevent, arriving from the other end of the same sentence.
// BUG-352's gate rejects `life.`/`language.`/`markets.` as fragment tails; this is the fix.
// The DISPLAY NAME of each category — the label on the category page, in the category
// breadcrumb on every tool page, and in the tool pages' BreadcrumbList JSON-LD.
// It lived as a local `const` inside functions/tools/[[catchall]].js (and as a second
// inline copy in the hub branch), so anything outside that Function could not name a
// category without copying the list again — the BUG-114 shape. One owner, imported
// where it is needed.
export const CAT_LABELS = {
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
  'ai-language': 'AI Language'
};

export const CAT_NOUNS = {
  'formatters': 'code formatters',
  'calculators': 'calculators',
  'generators': 'generators',
  'converters': 'converters',
  'media': 'media tools',
  'network': 'network tools',
  'code-testing': 'code testing tools',
  'pdf-tools': 'PDF tools',
  'life': 'everyday utilities',
  'finance': 'finance tools',
    'ai-language': 'AI language tools'
};

// Title Case noun phrases for category page H1 — matches CAT_LABELS capitalization
// to avoid "Title/H1 keyword capitalization inconsistency" (SquirrelScan content-quality).
// Used by [[catchall]].js for the category page H1: "Category Name — N Free Online [noun phrase]".
//
// BUG-618 (2026-12-27): every one of these used to be a COPY of CAT_LABELS, so the H1 read
// "Code Formatters — 14 Free Online Code Formatters" — the primary keyword phrase printed twice
// in one heading, on 10 of the 11 category hubs. The review bot named it as a content-quality
// defect on 6 pages ("H1 repeats the primary keyword phrase \"Code Formatters\" twice within the
// same heading" / "H1 nearly duplicates title tag" / "H1 repeats 'Generators' redundantly").
//
// The tail is now a DIFFERENT noun phrase, so the heading says the keyword once and adds a
// second, complementary term (semantic variety instead of a duplicated keyword). Two rules to
// keep when editing this map:
//   1. no word of the category's own CAT_LABELS may appear in its tail (that is the repetition);
//   2. the tail must not repeat CAT_TITLE_KEYWORDS either — those live in the <title>, and
//      reusing them is what made the H1 a near-duplicate of the title.
// The gate that enforces both: test-scripts/bug618-category-h1-gate.js.
export const CAT_H1_NOUNS = {
  'formatters': 'Beautifiers & Validators',
  'calculators': 'Everyday Solvers',
  'generators': 'Secrets & Identifiers',
  'converters': 'Transformers & Translators',
  'media': 'Editors & Compressors',
  'network': 'Diagnostics & Lookups',
  'code-testing': 'Runners & Validators',
  'pdf-tools': 'Editors & Signers',
  'life': 'Clocks & Everyday Helpers',
  'finance': 'Calculators & Price Trackers',
  'ai-language': 'Writers & Summarizers'
};

// SEO: Key format/tool keywords to include in category page <title> for long-tail visibility.
// Each entry is a short comma-separated list of the 2-3 most distinctive formats in that category.
// Kept concise to keep <title> under ~60 chars. Used by [[catchall]].js to build:
// "{CAT_LABELS[cat]}: {CAT_TITLE_KEYWORDS[cat]} - {count} Tools | DevTools Hub"
export const CAT_TITLE_KEYWORDS = {
  'formatters': 'JSON, HTML, SQL',
  'calculators': 'Date, Loan, BMI',
  'generators': 'Password, QR, UUID',
  'converters': 'Unit, Currency, Color',
  'media': 'Image, Video, Audio',
  'network': 'DNS, SSL, WHOIS',
  'code-testing': 'Regex, JWT, Grammar',
  'pdf-tools': 'Merge, Split, Convert',
  'life': 'Weather, Timer',
  'finance': 'Stock, Crypto',
  'ai-language': 'Translate, Detect'
};

// Category order — single source of truth for the 11 categories' display order.
// Used by index.js (homepage), [[catchall]].js (tools index & category pages),
// llms.txt.js, and any other surface that lists categories.
export const CAT_ORDER = [
  ['formatters', 'Code Formatters'],
  ['calculators', 'Calculators'],
  ['generators', 'Generators'],
  ['converters', 'Converters'],
  ['media', 'Media Tools'],
  ['network', 'Network Tools'],
  ['code-testing', 'Code Testing'],
  ['pdf-tools', 'PDF Tools'],
  ['life', 'Daily Life'],
  ['finance', 'Money & Markets'],
  ['ai-language', 'AI Language']
];

// Differentiated meta descriptions for each category page (120-155 chars).
// Each includes the category's unique value proposition + top tools to improve CTR.
// Used by [[catchall]].js for category page meta/og/twitter description.
// Each ends with "Browse all {count} free online <noun>." to satisfy bug359-category-desc-gate.js.
// Note: must be <=155 chars AFTER HTML entity encoding (esc). & -> &amp; adds 4 chars.
//
// BUG-617: the tool count is `{count}`, NOT a literal. It used to be typed in, and the page's own
// title/H1 (derived from manifest.txt) drifted away from it the moment a tool was added to a
// category: /tools/media/ published "75 Free Online Tools" in its <title> and "74 tools" twice in
// its description. That is the BUG-114/352/359 "second implementation" shape — the count was
// derived on one surface and hand-copied on another. `{count}` is resolved from the manifest at
// render time, exactly like the FAQ strings' `{count}`/`{names}` in [[catchall]].js (BUG-288), so
// it cannot drift again. Do NOT type a number back in here.
//
// SEO-2 / B1 fix: each description now has a unique opening hook and tool examples
// specific to that category, breaking the template pattern that made them all sound similar.
// NO literal numbers in the body — only {count} placeholder at the end.
//
// BUG-683 (2026-12-16): the brand name was in NONE of these 11 strings, and the primary
// keyword only ever appeared in the trailing suffix — measured at position 123-139 of
// every description, i.e. past the ~60 characters a SERP snippet actually shows. Two
// rounds of the review bot said the same thing in two words: first "meta description
// lacks/omits brand name", then (after the brand was added but placed before the
// suffix) "meta description buries brand name at the end".
//
// The invariant is now a POSITION, not a presence check: **the brand is at position 0
// and the category's primary keyword inside the first 60 characters.** So every
// description opens "DevTools Hub's <noun phrase> …" and ends with the gate's suffix
// "Browse all {count} free online <noun>." — brand AND keyword both in the window a
// searcher actually sees, with the suffix shape BUG-359's gate requires untouched.
// Presence alone was the bug that let round two land: "contains DevTools Hub" was
// satisfied by a brand parked at the very end.
//
// Keep both facts when editing: length 120-155 AFTER HTML entity encoding
// (`esc()` turns & into &amp;, +4 chars) and the suffix shape the gate checks.
export const CAT_META_DESCRIPTIONS = {
  'formatters': "Fix broken JSON, SQL, HTML, CSS, YAML, XML with exact line-by-line error positions. Zero upload, browser-only. Browse all {count} free online code formatters.",
  'calculators': "Solve date math, loan payments, BMI, percentages, tiling instantly. No signup, runs locally. Browse all {count} free online calculators.",
  'generators': "Create secure passwords, UUIDs, QR codes, cron expressions, citations. Browser crypto, nothing leaves device. Browse all {count} free online generators.",
  'converters': "Convert units, currencies, time zones, colors, cases, file formats. Deterministic formulas, no server roundtrip. Browse all {count} free online converters.",
  'media': "Compress, resize, crop, convert, transcribe images, video, audio. Browser-based, fully private, no upload. Browse all {count} free online media tools.",
  'network': "Diagnose DNS, SSL certificates, WHOIS, IP, email, speed. Client-side tools query live endpoints. Browse all {count} free online network tools.",
  'code-testing': "Validate regex, JWT tokens, grammar, text diffs, math, typing. Instant feedback, no upload, runs locally. Browse all {count} free online code testing tools.",
  'pdf-tools': "Merge, split, compress, sign, redact, convert PDFs in browser. Documents never leave your device. Browse all {count} free online PDF tools.",
  'life': "Check weather, world time, stopwatch, timer, holidays, astronomy. Real planetary data, no ads. Browse all {count} free online everyday utilities.",
  'finance': "Track live stocks, crypto, gold, forex + calculate loans, mortgages, APR. Real-time market data. Browse all {count} free online finance tools.",
  'ai-language': "Translate, paraphrase, detect AI text, cite sources, build resumes. Multi-model fallback, private by default. Browse all {count} free online AI language tools."
};

// BUG-359: cut at the last SENTENCE boundary inside `max`, not the last word.
// The word cut (`smartTruncate`, which this replaces) published sentence fragments:
// 11 of 11 category pages shipped a meta description whose last sentence was a
// fragment — "... and typing. Built for.", "... YAML, and more - your code never",
// "... currency exchange." — because a fragment is what a word boundary produces.
// Falls back to the word cut only when no sentence ends in time, so a blurb that is
// one over-long sentence degrades the old way instead of losing everything.
export function sentenceTruncate(s, max) {
  if (s.length <= max) return s;
  // lastIndexOf matches whose START index is <= max-1, so the returned prefix is <= max-1+1.
  const sentence = s.lastIndexOf('. ', Math.max(0, max - 1));
  if (sentence > max * 0.5) return s.substring(0, sentence + 1);
  const cut = s.substring(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.substring(0, sp) : cut).replace(/[,;:.]$/, '') + '.';
}
