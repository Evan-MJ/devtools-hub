// Single-page GEO (Generative Engine Optimization) audit. Input: any public page URL.
//
// Fetches: the page, robots.txt, llms.txt, llms-full.txt — four requests, no more.
// SSRF guard is normalizeDomain() from libs/ai-crawl-audit.js — the same guard
// sitemap-audit, ai-crawler-checker and seo-check use, so one host cannot be
// probed privately through one tool and publicly through another.
import { normalizeDomain } from '../../libs/ai-crawl-audit.js';
import { scoreGeo } from '../../libs/geo-audit.js';

const UA = 'Mozilla/5.0 (compatible; DevToolsHub-Geo-Audit/1.0; +https://tools.scoreroute.com/tools/geo-audit/)';
const TIMEOUT_MS = 9000;
const MAX_BYTES = 500000;

async function fetchRaw(url, accept, redirect) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': accept }, redirect: redirect || 'manual', signal: controller.signal });
    return { status: res.status, location: res.headers.get('location'), type: (res.headers.get('content-type') || '').toLowerCase(), res, error: null };
  } catch (e) {
    return { status: 0, location: null, type: '', res: null, error: e && e.name === 'AbortError' ? 'timed out after ' + TIMEOUT_MS / 1000 + 's' : (e && e.message) || 'fetch failed' };
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(res, max) {
  if (!res || !res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = '';
  let total = 0;
  try {
    while (total < max) {
      const chunk = await reader.read();
      if (chunk.done) break;
      out += decoder.decode(chunk.value, { stream: true });
      total += chunk.value.length;
    }
  } catch (e) { /* truncated body is fine */ }
  try { await reader.cancel(); } catch (e) { /* already closed */ }
  return out;
}

// llms.txt / robots.txt follow redirects (they often live behind a CDN path);
// the page itself gets at most one same-host hop, same as seo-check.
async function fetchText(url) {
  const r = await fetchRaw(url, 'text/plain,text/markdown,text/html;q=0.6,*/*;q=0.4', 'follow');
  if (r.status === 0) return { status: 0, text: '', type: '', error: r.error };
  if (!r.res || !r.res.ok) return { status: r.status, text: '', type: r.type, error: null };
  const text = (await readCapped(r.res, 200000)).slice(0, 200000);
  return { status: r.status, text, type: r.type, error: null };
}

export async function onRequest(context) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  };
  if (context.request.method === 'OPTIONS') return new Response(null, { headers, status: 204 });
  if (context.request.method !== 'GET') return new Response(JSON.stringify({ error: 'Use GET' }), { status: 405, headers });

  try {
    const raw = String(new URL(context.request.url).searchParams.get('url') || '').trim();
    if (!raw) return new Response(JSON.stringify({ error: 'Enter the address of the page you want audited.' }), { status: 400, headers });

    const withScheme = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw;
    let parsed;
    try { parsed = new URL(withScheme); } catch (e) { parsed = null; }
    if (!parsed) return new Response(JSON.stringify({ error: 'That does not parse as a URL.' }), { status: 400, headers });
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return new Response(JSON.stringify({ error: 'Only http and https addresses can be audited.' }), { status: 400, headers });
    }

    const domain = normalizeDomain(parsed.hostname);
    if (!domain) return new Response(JSON.stringify({ error: 'Enter a public web address such as example.com/page. Private hosts, IP addresses and local names are not accepted.' }), { status: 400, headers });

    const origin = parsed.protocol + '//' + domain;
    const started = Date.now();

    const [robots, llms, llmsFull] = await Promise.all([
      fetchText(origin + '/robots.txt'),
      fetchText(origin + '/llms.txt'),
      fetchText(origin + '/llms-full.txt'),
    ]);

    const first = await fetchRaw(withScheme, 'text/html,application/xhtml+xml,*/*;q=0.5');
    let page = first;
    let finalUrl = withScheme;

    // Exactly one hop, only to a host that passes the same guard.
    if (first.status >= 300 && first.status < 400 && first.location) {
      let target;
      try { target = new URL(first.location, withScheme).toString(); } catch (e) { target = null; }
      if (target && normalizeDomain(new URL(target).hostname) === domain) {
        const second = await fetchRaw(target, 'text/html,application/xhtml+xml,*/*;q=0.5', 'manual');
        if (second.status !== 0) {
          finalUrl = target;
          page = second;
        }
      }
    }

    const html = page.status === 200 ? (await readCapped(page.res, MAX_BYTES)) : '';
    const result = scoreGeo({
      url: withScheme,
      finalUrl,
      domain,
      status: page.status,
      html,
      robotsTxt: robots.text,
      robotsStatus: robots.status,
      llmsTxt: llms.text,
      llmsStatus: llms.status,
      llmsType: llms.type,
      llmsFullStatus: llmsFull.status,
    });
    result.elapsedMs = Date.now() - started;
    result.pageStatus = page.status;
    result.robotsStatus = robots.status;
    result.llmsStatus = llms.status;
    result.llmsFullStatus = llmsFull.status;
    result.probeErrors = {
      robots: robots.error || null,
      llms: llms.error || null,
      llmsFull: llmsFull.error || null,
      page: page.error || null,
    };

    return new Response(JSON.stringify(result), { headers });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e && e.message) || 'Audit failed' }), { headers, status: 500 });
  }
}
