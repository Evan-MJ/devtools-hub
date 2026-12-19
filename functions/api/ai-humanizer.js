/**
 * AI Humanizer API - Multi-stage DeAI pipeline
 *
 * Endpoints:
 *   POST /api/ai-humanizer   - Humanize text (proxy to DeAI)
 *   GET  /api/ai-humanizer   - Health check
 *
 * Env: DEVTOOLS_DEAI_KEY (required, configured in Cloudflare Pages)
 * DeAI Service: https://deai.029101.xyz (self-hosted)
 *
 * Pipeline (5 stages):
 *   1. Detector ensemble (MAGE + brandonwise + Burstiness)
 *   2. LLM rewrite with style constraints
 *   3. T5 sentence-level rephrasing
 *   4. opus-mt back-translation (en→de/fr→en)
 *   5. Token adversarial + quality gate
 *
 * Modes:
 *   safe        - skip if already human (~1-2s)
 *   balanced    - LLM + T5 rewrite (~10-30s) [default]
 *   aggressive  - all 5 stages including back-translation (~30-90s)
 *
 * Multi-run: 1-3, generates N candidates, picks lowest MAGE score
 */

var DEAI_BASE = 'https://deai.029101.xyz';
var MIN_LEN = 20;
var MAX_LEN = 20000;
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

function sleep(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

async function deaiHumanizeSingle(env, text, mode, multiRun, adversarial) {
  var key = env.DEVTOOLS_DEAI_KEY;
  if (!key) {
    throw new Error('DEAI key not configured (DEVTOOLS_DEAI_KEY)');
  }

  var body = {
    text: text,
    mode: mode,
    multi_run: multiRun,
    adversarial: adversarial,
    return_readability: false,
    wait: true
  };

  var resp = await fetch(DEAI_BASE + '/humanize', {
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

async function deaiBulkHumanize(env, items, mode, multiRun) {
  var key = env.DEVTOOLS_DEAI_KEY;
  if (!key) {
    throw new Error('DEAI key not configured (DEVTOOLS_DEAI_KEY)');
  }

  // Bulk items: max 20, each text 20-20000 chars
  if (items.length > 20) {
    throw new Error('Bulk mode maximum 20 items. Got: ' + items.length);
  }
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (!item.text || item.text.length < MIN_LEN) {
      throw new Error('Bulk item ' + (i+1) + ': text must be at least ' + MIN_LEN + ' characters');
    }
    if (item.text.length > MAX_LEN) {
      throw new Error('Bulk item ' + (i+1) + ': text exceeds ' + MAX_LEN + ' character limit');
    }
    if (!item.mode) item.mode = mode;
  }

  var body = {
    items: items,
    mode: mode,
    multi_run: multiRun
  };

  var resp = await fetch(DEAI_BASE + '/bulk', {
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

function normalizeDeaiResult(raw, originalText) {
  return {
    humanized_text: raw.result || '',
    original_text: originalText,
    skipped: !!raw.skipped,
    reason: raw.reason || null,
    stage_reached: raw.stage_reached != null ? raw.stage_reached : null,
    elapsed_sec: raw.elapsed_sec != null ? raw.elapsed_sec : null,
    scores: {
      original: {
        mage: raw.mage_before != null ? raw.mage_before : null,
        bw: raw.original_score != null ? raw.original_score : null
      },
      humanized: {
        mage: raw.mage_after != null ? raw.mage_after : null,
        bw: raw.new_score != null ? raw.new_score : null
      }
    },
    ensemble: raw.ensemble || null,
    readability: raw.readability || null,
    mode: raw.mode || null
  };
}

export async function onRequest(context) {
  if (context.request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }

  if (context.request.method === 'GET') {
    return json({
      tool: 'ai-humanizer',
      version: '1.0.0',
      status: 'ready',
      upstream: 'DeAI Service v1.7.0',
      modes: Object.keys(ALLOWED_MODES),
      limits: { min_len: MIN_LEN, max_len: MAX_LEN, multi_run_max: 5, bulk_max: 20 },
      endpoint: '/api/ai-humanizer (single text) or bulk array mode'
    });
  }

  if (context.request.method !== 'POST') {
    return json({ error: 'Method not allowed. Use GET for health or POST to humanize.' }, 405);
  }

  var body;
  try { body = await context.request.json(); }
  catch (e) { return json({ error: 'Invalid JSON body' }, 400); }

  // Detect bulk mode: if body contains 'items' array, process as bulk
  if (body.items && Array.isArray(body.items)) {
    var items = body.items;
    var mode = (body.mode || 'balanced').toString();
    var multiRun = parseInt(body.multi_run, 10);
    if (!multiRun || multiRun < 1) multiRun = 1;
    if (multiRun > 5) multiRun = 5;

    if (!ALLOWED_MODES[mode]) {
      return json({ error: 'Invalid mode. Use safe, balanced, or aggressive.' }, 400);
    }

    // Validate bulk items count
    if (items.length > 20) {
      return json({ error: 'Bulk mode maximum 20 items. Got: ' + items.length }, 400);
    }

    // Validate each item's text length
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!item.text || item.text.length < MIN_LEN) {
        return json({ error: 'Bulk item ' + (i+1) + ': text must be at least ' + MIN_LEN + ' characters. Current: ' + (item.text ? item.text.length : 0) }, 400);
      }
      if (item.text.length > MAX_LEN) {
        return json({ error: 'Bulk item ' + (i+1) + ': text exceeds ' + MAX_LEN + ' character limit. Current: ' + item.text.length }, 400);
      }
      // Set default mode per item if not specified
      if (!item.mode) item.mode = mode;
    }

    try {
      var raw = await deaiBulkHumanize(context.env, items, mode, multiRun);
      var results = [];
      // Build result objects for each item - the bulk response structure
      // follows the same pattern as single humanize but as an array
      if (raw && Array.isArray(raw)) {
        for (var j = 0; j < raw.length; j++) {
          results.push(normalizeDeaiResult(raw[j], items[j]?.text || ''));
        }
      } else if (raw && raw.result) {
        // Single result wrapped
        results.push(normalizeDeaiResult(raw, items[0]?.text || ''));
      }
      return json({ result: results, bulk: true, item_count: items.length });
    } catch (e) {
      console.error('AI Humanizer bulk error:', e && e.message);
      return json({ error: e.message || 'Unknown error from DeAI bulk service' }, 500);
    }
  }

  // Single text mode (original behavior)
  var text = (body.text || '').toString();
  var mode = (body.mode || 'balanced').toString();
  var multiRun = parseInt(body.multi_run, 10);
  if (!multiRun || multiRun < 1) multiRun = 1;
  if (multiRun > 5) multiRun = 5;

  var adversarial = body.adversarial === true;

  if (!ALLOWED_MODES[mode]) {
    return json({ error: 'Invalid mode. Use safe, balanced, or aggressive.' }, 400);
  }
  if (!text || text.length < MIN_LEN) {
    return json({ error: 'Text must be at least ' + MIN_LEN + ' characters. Current: ' + text.length }, 400);
  }
  if (text.length > MAX_LEN) {
    return json({ error: 'Text exceeds ' + MAX_LEN + ' character limit. Current: ' + text.length }, 400);
  }

  try {
    var raw = await deaiHumanizeSingle(context.env, text, mode, multiRun, adversarial);
    var normalized = normalizeDeaiResult(raw, text);
    return json(normalized);
  } catch (e) {
    console.error('AI Humanizer error:', e && e.message);
    return json({ error: e.message || 'Unknown error from DeAI service' }, 500);
  }
}
