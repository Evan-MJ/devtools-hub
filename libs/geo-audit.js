// GEO (Generative Engine Optimization) audit scoring. Pure functions, no I/O —
// imported by functions/api/geo-audit.js and testable in Node without a Worker.
//
// Six signals, weighted by how directly they decide whether an AI engine can
// read, understand and quote a page. Reuses the robots/llms.txt layer from
// ai-crawl-audit.js and the head/schema parsers from seo-audit.js so this
// cannot disagree with those tools about the same files.
import {
  parseRobots,
  checkAccess,
  validateLlmsTxt,
  llmsTxtTemplate,
} from './ai-crawl-audit.js';
import { parseHead, parseSchema } from './seo-audit.js';

// Mirrors the template in ai-crawl-audit.js (not exported there). Kept local so this
// module does not change the shared lib's export surface for one consumer.
const AI_GROUP_TEMPLATE = [
  'User-agent: GPTBot', 'Allow: /', '',
  'User-agent: OAI-SearchBot', 'Allow: /', '',
  'User-agent: ChatGPT-User', 'Allow: /', '',
  'User-agent: ClaudeBot', 'Allow: /', '',
  'User-agent: Claude-SearchBot', 'Allow: /', '',
  'User-agent: PerplexityBot', 'Allow: /', '',
  'User-agent: Google-Extended', 'Allow: /', '',
  'User-agent: Applebot-Extended', 'Allow: /', '',
  'User-agent: meta-externalagent', 'Allow: /', '',
  'User-agent: CCBot', 'Allow: /', '',
];

// Signal weights sum to 100.
const W = {
  crawlers: 25,
  llms: 20,
  schema: 20,
  content: 15,
  eeat: 10,
  meta: 10,
};
const SIGNAL_KEYS = ['crawlers', 'llms', 'schema', 'content', 'eeat', 'meta'];
const SIGNAL_LABELS = {
  crawlers: 'AI Crawler Access',
  llms: 'llms.txt',
  schema: 'Structured Data',
  content: 'Content Structure',
  eeat: 'E-E-A-T Signals',
  meta: 'Meta & Social',
};

// The AI search crawlers whose access decides whether you get cited (vs trained on).
const SEARCH_TOKENS = ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot', 'Googlebot', 'Bingbot', 'MistralAI-User'];

function stripTags(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Score a page for AI citability.
 *
 * @param {object} input
 * @param {string} input.url          Original URL given by the visitor
 * @param {string} input.finalUrl     After at most one same-host redirect
 * @param {string} input.domain       Normalized hostname
 * @param {number} input.status       HTTP status of the page
 * @param {string} input.html         Page HTML (capped)
 * @param {string} input.robotsTxt    robots.txt body (may be '')
 * @param {number} input.robotsStatus HTTP status of /robots.txt
 * @param {string} input.llmsTxt      llms.txt body (may be '')
 * @param {number} input.llmsStatus   HTTP status of /llms.txt
 * @param {string} input.llmsType     Content-Type of llms.txt
 * @param {number} input.llmsFullStatus HTTP status of /llms-full.txt
 * @returns {{score:number, grade:string, signals:Array, findings:Array, fixes:Object}}
 */
export function scoreGeo(input) {
  const {
    url, finalUrl, domain, status, html,
    robotsTxt, robotsStatus,
    llmsTxt, llmsStatus, llmsType, llmsFullStatus,
  } = input;

  const findings = [];
  const fixes = {};
  const signals = [];

  // Unreachable page: nothing to score. Cloudflare answers an unresolvable host with a
  // 530 rather than a connection error, so "0 or 5xx" is the dead signal for the page.
  const pageDead = status === 0 || status >= 500;
  if (pageDead) {
    findings.push({
      level: 'error',
      signal: 'content',
      title: 'The page did not answer',
      msg: 'HTTP status ' + status + '. There is nothing to score until the page responds with a 2xx or 3xx.',
      fix: null,
    });
    return {
      url,
      finalUrl: finalUrl || url,
      domain,
      status,
      score: 0,
      grade: 'F',
      signals: SIGNAL_KEYS.map((k) => ({ key: k, label: SIGNAL_LABELS[k], weight: W[k], points: 0, note: 'unreachable' })),
      findings,
      rankedFixes: [],
      summary: { errors: 1, warns: 0, infos: 0, passed: 0, totalSignals: 6 },
      fixes: { robotsGroup: AI_GROUP_TEMPLATE.join('\n'), llmsTemplate: llmsTxtTemplate(domain) },
    };
  }

  // --- Signal 1: AI crawler access (25) ---
  const robotsPresent = robotsStatus === 200;
  const robots = robotsPresent ? parseRobots(robotsTxt) : { groups: [], sitemaps: [], hasWildcard: false };
  const byToken = {};
  for (const t of SEARCH_TOKENS) {
    byToken[t] = checkAccess(robots, t, '/');
  }
  const allowedCount = SEARCH_TOKENS.filter((t) => byToken[t].allowed).length;
  const searchBlocked = SEARCH_TOKENS.filter((t) => !byToken[t].allowed);

  let crawlerPts = 0;
  let crawlerNote = '';
  if (robotsStatus === 0) {
    findings.push({ level: 'error', signal: 'crawlers', title: 'Could not reach /robots.txt', msg: 'The request timed out or failed. AI crawlers face the same problem and will treat the site as unreachable.', fix: null });
    crawlerNote = 'unreachable';
  } else if (!robotsPresent) {
    // 404 = no restrictions, every crawler allowed. Good for GEO.
    crawlerPts = W.crawlers;
    crawlerNote = 'no robots.txt, all allowed';
    findings.push({ level: 'info', signal: 'crawlers', title: 'No robots.txt — every AI crawler is allowed', msg: 'A 404 on /robots.txt means no restrictions. That is fine for access, but you lose the chance to state a policy or list your sitemap.', fix: null });
  } else if (allowedCount === SEARCH_TOKENS.length) {
    crawlerPts = W.crawlers;
    crawlerNote = 'all ' + SEARCH_TOKENS.length + ' search bots allowed';
  } else {
    crawlerPts = Math.round((allowedCount / SEARCH_TOKENS.length) * W.crawlers);
    crawlerNote = allowedCount + '/' + SEARCH_TOKENS.length + ' allowed';
    findings.push({
      level: 'error',
      signal: 'crawlers',
      title: searchBlocked.length + ' AI search crawler' + (searchBlocked.length > 1 ? 's are' : ' is') + ' blocked',
      msg: 'Blocked: ' + searchBlocked.join(', ') + '. Each one decides separately whether it can read your pages, and a blocked search bot cannot cite you in an answer.',
      fix: 'Add to robots.txt:\n\n' + searchBlocked.map((t) => 'User-agent: ' + t + '\nAllow: /').join('\n\n'),
    });
    fixes.robotsGroup = AI_GROUP_TEMPLATE.join('\n');
  }
  signals.push({ key: 'crawlers', label: 'AI Crawler Access', weight: W.crawlers, points: crawlerPts, note: crawlerNote });

  // --- Signal 2: llms.txt (20) ---
  const llmsFound = llmsStatus === 200;
  let llmsPts = 0;
  let llmsNote = '';
  if (!llmsFound) {
    findings.push({
      level: 'error',
      signal: 'llms',
      title: 'No llms.txt at /llms.txt',
      msg: 'llmstxt.org asks every domain to publish a short index of the pages worth reading. Without it an agent has to guess which of your pages matter.',
      fix: 'Create /llms.txt with at least a H1 and a few links to your best pages. Template below.',
    });
    fixes.llmsTemplate = llmsTxtTemplate(domain);
    llmsNote = 'missing';
  } else {
    const validation = validateLlmsTxt(llmsTxt);
    const searchBlockedLlms = SEARCH_TOKENS.filter((t) => !checkAccess(robots, t, '/llms.txt').allowed);
    if (searchBlockedLlms.length === SEARCH_TOKENS.length) {
      llmsPts = 0;
      llmsNote = 'present but blocked';
      findings.push({ level: 'error', signal: 'llms', title: 'llms.txt exists but every AI search bot is blocked from it', msg: 'Blocked: ' + searchBlockedLlms.join(', ') + '. The file is useless if the agents that would read it cannot reach it.', fix: 'Allow these bots on /llms.txt in robots.txt:\n\n' + searchBlockedLlms.map((t) => 'User-agent: ' + t + '\nAllow: /llms.txt').join('\n\n') });
    } else if (validation && validation.issues.some((i) => i.level === 'error')) {
      llmsPts = Math.round(W.llms * 0.4);
      llmsNote = 'present but invalid';
      findings.push({ level: 'warn', signal: 'llms', title: 'llms.txt has validation errors', msg: validation.issues.filter((i) => i.level === 'error').map((i) => i.title).join('; '), fix: fixes.llmsTemplate || null });
      fixes.llmsTemplate = llmsTxtTemplate(domain);
    } else if (llmsType && /text\/html/i.test(llmsType)) {
      llmsPts = Math.round(W.llms * 0.6);
      llmsNote = 'served as text/html';
      findings.push({ level: 'warn', signal: 'llms', title: 'llms.txt is served as text/html', msg: 'It should be text/plain or text/markdown. Some fetchers refuse to treat HTML as a document.', fix: null });
    } else if (llmsFullStatus !== 200) {
      llmsPts = Math.round(W.llms * 0.8);
      llmsNote = 'index only, no llms-full.txt';
      findings.push({ level: 'warn', signal: 'llms', title: 'No /llms-full.txt', msg: 'llms.txt is a short index. The full text lives at /llms-full.txt, where agents look for content they can quote.', fix: 'Publish /llms-full.txt with the full text of your key pages.' });
    } else {
      llmsPts = W.llms;
      llmsNote = 'present, valid, full version too';
    }
  }
  signals.push({ key: 'llms', label: 'llms.txt', weight: W.llms, points: llmsPts, note: llmsNote });

  // --- Signal 3: Structured data (20) ---
  const schema = parseSchema(html || '');
  const blocks = schema.blocks || [];
  const parsed = blocks.filter((b) => b.valid);
  const unparseable = blocks.filter((b) => !b.valid);
  // parseSchema already flattens every @type (including @graph) into block.types and schema.types.
  const types = new Set(schema.types || []);
  const hasWebPage = types.has('WebPage') || types.has('Article') || types.has('FAQPage') || types.has('HowTo') || types.has('Product') || types.has('SoftwareApplication');
  const hasOrg = types.has('Organization') || types.has('Person');
  let schemaPts = 0;
  let schemaNote = '';
  if (blocks.length === 0) {
    findings.push({ level: 'error', signal: 'schema', title: 'No JSON-LD structured data', msg: 'Without schema an AI engine has to guess your entities from prose. A clean JSON-LD block is the fastest way to say what the page is.', fix: 'Add to <head>:\n\n<script type="application/ld+json">\n{\n  "@context": "https://schema.org",\n  "@type": "WebPage",\n  "name": "Your page title",\n  "description": "One sentence summary",\n  "url": "' + (finalUrl || url || 'https://example.com/') + '"\n}\n<\/script>' });
    schemaNote = 'none';
  } else if (unparseable.length > 0) {
    schemaPts = Math.round(W.schema * 0.3);
    schemaNote = unparseable.length + ' unparseable block' + (unparseable.length > 1 ? 's' : '');
    findings.push({ level: 'error', signal: 'schema', title: unparseable.length + ' JSON-LD block' + (unparseable.length > 1 ? 's' : '') + ' cannot be parsed', msg: 'A block that fails JSON.parse is silently discarded. The page still looks instrumented while every consumer sees nothing.', fix: 'Open the block in a JSON validator and fix the syntax. Common causes: a trailing comma, an unescaped <, or a missing "@type".' });
  } else if (!hasWebPage) {
    schemaPts = Math.round(W.schema * 0.5);
    schemaNote = parsed.length + ' block(s), no WebPage/Article type';
    findings.push({ level: 'warn', signal: 'schema', title: 'JSON-LD present but no WebPage or Article type', msg: 'Found: ' + [...types].slice(0, 8).join(', ') + '. An engine needs a top-level type that says what this document is before it can cite it.', fix: 'Add a WebPage (or Article) block as shown in the fix for "No JSON-LD".' });
  } else if (!hasOrg) {
    schemaPts = Math.round(W.schema * 0.8);
    schemaNote = parsed.length + ' block(s), no Organization/Person';
    findings.push({ level: 'info', signal: 'schema', title: 'No Organization or Person entity in JSON-LD', msg: 'An engine that cannot attach the page to a known entity treats it as anonymous. An Organization block with a name and url fixes that.', fix: null });
  } else {
    schemaPts = W.schema;
    schemaNote = parsed.length + ' valid block(s), ' + types.size + ' type(s)';
  }
  signals.push({ key: 'schema', label: 'Structured Data', weight: W.schema, points: schemaPts, note: schemaNote });

  // --- Signal 4: Content structure (15) ---
  const bodyText = stripTags(html);
  const words = bodyText ? bodyText.split(/\s+/).length : 0;
  const h1s = (String(html || '').match(/<h1[\s>]/gi) || []).length;
  const h2s = (String(html || '').match(/<h2[\s>]/gi) || []).length;
  const h3s = (String(html || '').match(/<h3[\s>]/gi) || []).length;
  const headings = h1s + h2s + h3s;
  // A "direct answer" heuristic: first 120 words after the first heading, or the meta description.
  const head = parseHead(html || '');
  const desc = head.description || '';
  const ogTitle = head.og && head.og['og:title'] ? head.og['og:title'] : '';
  const ogImage = head.og && head.og['og:image'] ? head.og['og:image'] : '';
  const firstPara = bodyText.slice(0, 400);
  const hasDirectAnswer = Boolean(desc) || (firstPara.length > 80 && firstPara.split(/[.!?]/)[0].length > 40);
  const hasLists = /<(ul|ol)[\s>]/i.test(html || '');
  const hasTable = /<table[\s>]/i.test(html || '');

  let contentPts = 0;
  const contentParts = [];
  if (words >= 300) { contentPts += 6; contentParts.push(words + ' words'); }
  else if (words >= 100) { contentPts += 3; contentParts.push(words + ' words (thin)'); }
  else { contentParts.push(words + ' words (too thin)'); }
  if (headings >= 3) { contentPts += 5; contentParts.push(headings + ' headings'); }
  else if (headings >= 1) { contentPts += 3; contentParts.push(headings + ' heading(s)'); }
  else contentParts.push('no headings');
  if (hasDirectAnswer) { contentPts += 4; contentParts.push('direct answer present'); }
  else contentParts.push('no clear direct answer');
  contentPts = Math.min(contentPts, W.content);
  if (words < 100) {
    findings.push({ level: 'warn', signal: 'content', title: 'Page body is very thin (' + words + ' words)', msg: 'AI engines quote passages, not stubs. A page under ~100 words rarely has a sentence worth lifting.', fix: null });
  }
  if (headings < 3) {
    findings.push({ level: 'warn', signal: 'content', title: 'Few or no headings (' + headings + ')', msg: 'Headings are the skeleton an engine uses to find the answer. Three or more H2/H3 sections give it anchors to quote from.', fix: null });
  }
  if (!hasDirectAnswer) {
    findings.push({ level: 'warn', signal: 'content', title: 'No clear direct answer near the top', msg: 'Put a one- or two-sentence answer to the page’s main question in the first paragraph. Engines lift that passage verbatim.', fix: null });
  }
  signals.push({ key: 'content', label: 'Content Structure', weight: W.content, points: contentPts, note: contentParts.join(', ') });

  // --- Signal 5: E-E-A-T / trust (10) ---
  let eeatPts = 0;
  const eeatParts = [];
  const canonical = head.canonical || '';
  const httpsOk = String(finalUrl || url || '').startsWith('https://');
  const hasAuthor = /"author"\s*:/.test(html || '') || /rel=["']author/i.test(html || '') || /byline|author/i.test(bodyText.slice(0, 2000));
  const hasDate = /datePublished|dateModified|article:published_time|date\s*:/i.test(html || '');

  if (httpsOk) { eeatPts += 3; eeatParts.push('HTTPS'); }
  else eeatParts.push('no HTTPS');
  if (canonical) { eeatPts += 2; eeatParts.push('canonical'); }
  else eeatParts.push('no canonical');
  if (hasAuthor) { eeatPts += 3; eeatParts.push('author signal'); }
  else eeatParts.push('no author');
  if (hasDate) { eeatPts += 2; eeatParts.push('date signal'); }
  else eeatParts.push('no date');
  eeatPts = Math.min(eeatPts, W.eeat);

  if (!hasAuthor) {
    findings.push({ level: 'info', signal: 'eeat', title: 'No author or publisher signal on the page', msg: 'An engine that cannot attribute the page to a known source treats it as anonymous and is less likely to quote it by name.', fix: null });
  }
  if (!canonical) {
    findings.push({ level: 'info', signal: 'eeat', title: 'No canonical URL', msg: 'Without a canonical the engine may see duplicate versions of the same content and pick one arbitrarily.', fix: 'Add to <head>:\n<link rel="canonical" href="' + (finalUrl || url || 'https://example.com/') + '">' });
  }
  signals.push({ key: 'eeat', label: 'E-E-A-T Signals', weight: W.eeat, points: eeatPts, note: eeatParts.join(', ') });

  // --- Signal 6: Meta & social (10) ---
  let metaPts = 0;
  const metaParts = [];
  const title = head.title || '';
  const hasOg = Boolean(ogTitle && ogImage);

  if (title.length >= 15 && title.length <= 70) { metaPts += 4; metaParts.push('title ' + title.length + ' chars'); }
  else if (title) { metaPts += 2; metaParts.push('title ' + title.length + ' chars (off-target)'); }
  else metaParts.push('no title');
  if (desc.length >= 50 && desc.length <= 170) { metaPts += 3; metaParts.push('description ok'); }
  else if (desc) { metaPts += 1; metaParts.push('description ' + desc.length + ' chars'); }
  else metaParts.push('no description');
  if (hasOg) { metaPts += 3; metaParts.push('og tags'); }
  else metaParts.push('no og:image/og:title');
  metaPts = Math.min(metaPts, W.meta);

  if (!title) {
    findings.push({ level: 'error', signal: 'meta', title: 'No <title>', msg: 'The title is the first thing an engine reads about the page. Without it the citation has no label.', fix: '<title>Descriptive page title | Site name</title>' });
  }
  if (!desc) {
    findings.push({ level: 'warn', signal: 'meta', title: 'No meta description', msg: 'The description is often the sentence an engine lifts as the snippet. Write one that answers the page’s main question.', fix: '<meta name="description" content="One sentence that answers the main question of this page.">' });
  }
  if (!hasOg) {
    findings.push({ level: 'info', signal: 'meta', title: 'Missing og:title or og:image', msg: 'Open Graph tags control how the page appears when shared. AI answer surfaces sometimes use them as a preview.', fix: '<meta property="og:title" content="' + (title || 'Page title') + '">\n<meta property="og:image" content="https://' + domain + '/og-image.png">' });
  }
  signals.push({ key: 'meta', label: 'Meta & Social', weight: W.meta, points: metaPts, note: metaParts.join(', ') });

  // --- Total ---
  const score = signals.reduce((s, x) => s + x.points, 0);
  const grade = score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : score >= 45 ? 'E' : 'F';
  const errors = findings.filter((f) => f.level === 'error').length;
  const warns = findings.filter((f) => f.level === 'warn').length;

  // Rank fixes by signal weight (highest-weight failing signal first).
  const ranked = findings
    .filter((f) => f.fix)
    .map((f) => ({ ...f, weight: W[f.signal] || 0 }))
    .sort((a, b) => b.weight - a.weight);

  return {
    url,
    finalUrl: finalUrl || url,
    domain,
    status,
    score,
    grade,
    signals,
    findings,
    rankedFixes: ranked,
    summary: {
      errors,
      warns,
      infos: findings.length - errors - warns,
      passed: signals.filter((s) => s.points === s.weight).length,
      totalSignals: signals.length,
    },
    fixes: {
      robotsGroup: AI_GROUP_TEMPLATE.join('\n'),
      llmsTemplate: llmsTxtTemplate(domain),
    },
  };
}
