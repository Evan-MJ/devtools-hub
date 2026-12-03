/**
 * AI Text Checker API - DeAI detector + humanizer proxy
 *
 * Endpoints:
 *   POST /api/ai-text-checker/score    - Score text with detector ensemble
 *   POST /api/ai-text-checker/humanize - Humanize text via 5-stage pipeline
 *
 * Env: DEVTOOLS_DEAI_KEY (required, configured in Cloudflare Pages)
 * DeAI Service: https://deai.029101.xyz (self-hosted)
 */

var DEAI_BASE = 'https://deai.029101.xyz';
var MIN_LEN = 20;
var MAX_LEN = 20000;
var HUMANIZE_MIN = 50;
var HUMANIZE_MAX = 20000;
var ALLOWED_MODES = { safe: 1, balanced: 1, aggressive: 1 };

var CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json' }, CORS)
  });
}

function deaiKey(env) {
  var key = env.DEVTOOLS_DEAI_KEY;
  if (!key) {
    throw new Error('DEAI key not configured (DEVTOOLS_DEAI_KEY)');
  }
  return key;
}

async function deaiRequest(env, path, body) {
  var key = deaiKey(env);
  var resp = await fetch(DEAI_BASE + path, {
    method: 'POST',
    headers: {
      'X-API-Key': key,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  if (resp.status === 429) {
    throw new Error('DeAI rate limit exceeded (60 req/min). Please wait a moment.');
  }
  if (resp.status === 422) {
    var errBody = await resp.json().catch(function() { return {}; });
    throw new Error('Validation error: ' + (errBody.detail ? JSON.stringify(errBody.detail) : 'invalid input'));
  }
  if (!resp.ok) {
    var errText = await resp.text().catch(function() { return ''; });
    throw new Error('DeAI HTTP ' + resp.status + ': ' + errText.substring(0, 200));
  }
  return await resp.json();
}

export async function onRequest(context) {
  if (context.request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }

  var url = new URL(context.request.url);
  var endpoint = url.pathname.replace('/api/ai-text-checker/', '');
  if (endpoint === '') endpoint = 'score';

  if (context.request.method === 'GET') {
    return json({
      tool: 'ai-text-checker',
      version: '1.0.0',
      status: 'ready',
      upstream: 'DeAI Service',
      endpoints: ['/score', '/humanize'],
      limits: {
        score_min_len: MIN_LEN,
        score_max_len: MAX_LEN,
        humanize_min_len: HUMANIZE_MIN,
        humanize_max_len: HUMANIZE_MAX,
        multi_run_max: 3
      }
    });
  }

  if (context.request.method !== 'POST') {
    return json({ error: 'Method not allowed. Use POST /score or POST /humanize.' }, 405);
  }

  if (endpoint === 'score') {
    return handleScore(context);
  }

  if (endpoint === 'humanize') {
    return handleHumanize(context);
  }

  return json({ error: 'Unknown endpoint. Use /score or /humanize.' }, 400);
}

async function handleScore(context) {
  var body;
  try { body = await context.request.json(); }
  catch (e) { return json({ error: 'Invalid JSON body' }, 400); }

  var text = (body.text || '').toString();
  if (!text || text.trim().length < MIN_LEN) {
    return json({ error: 'Text must be at least ' + MIN_LEN + ' characters. Current: ' + text.length }, 400);
  }
  if (text.length > MAX_LEN) {
    return json({ error: 'Text exceeds ' + MAX_LEN + ' character limit. Current: ' + text.length }, 400);
  }

  try {
    var raw = await deaiRequest(context.env, '/score', { text: text });
    return json(normalizeScore(raw, text));
  } catch (e) {
    console.error('AI Text Checker score error:', e && e.message);
    return json({ error: e.message || 'Unknown error from DeAI service' }, 500);
  }
}

function normalizeScore(raw, originalText) {
  var ensemble = raw.ensemble || null;
  var result = {
    text: originalText,
    brandonwise_score: raw.brandonwise_score != null ? raw.brandonwise_score : null,
    brandonwise_verdict: raw.brandonwise_verdict || null,
    mage_score: raw.mage_score != null ? raw.mage_score : null,
    mage_label: raw.mage_label || null,
    burstiness: ensemble ? ensemble.burstiness : null,
    ensemble: ensemble,
    readability: raw.readability || null,
    skipped: false,
    reason: null
  };
  if (raw.mage_score != null && raw.mage_score < 0.20) {
    result.skipped = true;
    result.reason = 'Text already reads as human-written (MAGE ' + raw.mage_score.toFixed(3) + '). No rewrite needed.';
  }
  return result;
}

async function handleHumanize(context) {
  var body;
  try { body = await context.request.json(); }
  catch (e) { return json({ error: 'Invalid JSON body' }, 400); }

  var text = (body.text || '').toString();
  var mode = (body.mode || 'balanced').toString();
  var multiRun = parseInt(body.multi_run, 10);
  if (!multiRun || multiRun < 1) multiRun = 1;
  if (multiRun > 3) multiRun = 3;

  if (!ALLOWED_MODES[mode]) {
    return json({ error: 'Invalid mode. Use safe, balanced, or aggressive.' }, 400);
  }
  if (!text || text.length < HUMANIZE_MIN) {
    return json({ error: 'Text must be at least ' + HUMANIZE_MIN + ' characters. Current: ' + text.length }, 400);
  }
  if (text.length > HUMANIZE_MAX) {
    return json({ error: 'Text exceeds ' + HUMANIZE_MAX + ' character limit. Current: ' + text.length }, 400);
  }

  try {
    var raw = await deaiRequest(context.env, '/humanize', {
      text: text,
      mode: mode,
      multi_run: multiRun,
      return_readability: false,
      wait: true
    });
    return json(normalizeHumanize(raw, text));
  } catch (e) {
    console.error('AI Text Checker humanize error:', e && e.message);
    return json({ error: e.message || 'Unknown error from DeAI service' }, 500);
  }
}

function normalizeHumanize(raw, originalText) {
  var ensemble = raw.ensemble || {};
  var mageBefore = raw.mage_before != null ? raw.mage_before : null;
  var mageAfter = raw.mage_after != null ? raw.mage_after : null;
  var bwBefore = raw.original_score != null ? raw.original_score : null;
  var bwAfter = raw.new_score != null ? raw.new_score : null;

  return {
    humanized_text: raw.result || '',
    original_text: originalText,
    skipped: !!raw.skipped,
    reason: raw.reason || null,
    stage_reached: raw.stage_reached != null ? raw.stage_reached : null,
    elapsed_sec: raw.elapsed_sec != null ? raw.elapsed_sec : null,
    scores: {
      original: {
        mage: mageBefore,
        bw: bwBefore,
        burstiness: ensemble.original ? ensemble.original.burstiness : null
      },
      humanized: {
        mage: mageAfter,
        bw: bwAfter,
        burstiness: ensemble.final ? ensemble.final.burstiness : null
      }
    },
    ensemble: ensemble || null,
    mode: raw.mode || null
  };
}
