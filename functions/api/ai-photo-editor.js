import { editImage, AGNES_SIZES } from '../../libs/agnes-image.js';

// Cloudflare Pages Function: AI Photo Editor
// POST /api/ai-photo-editor
//   Body:   { image: "data:image/jpeg;base64,...", prompt: "..." }
//   Success: the edited image bytes (Content-Type: image/png)
//   Failure: { error: "..." } as JSON
//
// One generation call (Agnes image-to-image) plus one fetch of the generated file.
// Nothing is stored here: the photo goes to the model provider, the edited file is
// streamed straight back to the browser.

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_PROMPT_CHARS = 400;
const RL_PREFIX = 'rl-ai-photo-editor:';
const RL_PER_MIN = 5;

function corsHeaders(extra) {
  return Object.assign({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  }, extra || {});
}

function jsonError(msg, status, extra) {
  return new Response(JSON.stringify({ error: msg }), {
    status: status || 500,
    headers: corsHeaders(Object.assign({ 'Content-Type': 'application/json' }, extra || {}))
  });
}

// Per-IP limiter on the shared KV. Fails open: an unbound KV must not take the tool down.
async function bumpRateLimit(kv, ip) {
  if (!kv || typeof kv.get !== 'function') return 0;
  try {
    const key = RL_PREFIX + ip;
    const cur = parseInt((await kv.get(key)) || '0', 10);
    const next = (Number.isFinite(cur) ? cur : 0) + 1;
    await kv.put(key, String(next), { expirationTtl: 60 });
    return next;
  } catch (e) {
    return 0;
  }
}

export async function onRequest({ request, env }) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }
  if (request.method !== 'POST') {
    return jsonError('Method not allowed', 405);
  }

  let payload;
  try {
    payload = await request.json();
  } catch (e) {
    return jsonError('Invalid JSON body', 400);
  }
  if (!payload || typeof payload !== 'object') return jsonError('Invalid JSON body', 400);

  const prompt = String(payload.prompt || '').trim();
  if (prompt.length < 3) return jsonError('Describe the edit in a few words.', 422);
  if (prompt.length > MAX_PROMPT_CHARS) {
    return jsonError('Keep the instruction under ' + MAX_PROMPT_CHARS + ' characters.', 422);
  }

  const image = typeof payload.image === 'string' ? payload.image.trim() : '';
  if (!/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(image)) {
    return jsonError('Send a PNG, JPEG or WebP image as a data URL.', 422);
  }
  const b64 = image.slice(image.indexOf(',') + 1);
  // base64 is 4 chars per 3 bytes: refuse an oversized photo before it reaches the provider.
  const approxBytes = Math.floor((b64.length * 3) / 4);
  if (approxBytes < 100) return jsonError('That image looks empty.', 422);
  if (approxBytes > MAX_IMAGE_BYTES) return jsonError('Image is larger than 6 MB.', 422);
  if (/[^A-Za-z0-9+/=]/.test(b64)) return jsonError('That image is not valid base64.', 422);

  const ip = request.headers.get('CF-Connecting-IP') || 'anon';
  const used = await bumpRateLimit(env.FEEDBACK_KV, ip);
  if (used > RL_PER_MIN) {
    return jsonError('Too many edits from this connection. Try again in a minute.', 429);
  }

  const size = AGNES_SIZES.includes(payload.size) ? payload.size : '1024x768';

  try {
    const out = await editImage({ imageDataUrl: image, prompt, size, env });
    return new Response(out.bytes, {
      status: 200,
      headers: corsHeaders({
        'Content-Type': out.type,
        'Cache-Control': 'no-store'
      })
    });
  } catch (e) {
    const status = (e && e.status) || 500;
    const extra = status === 429 ? { 'Retry-After': '30' } : {};
    return jsonError(e && e.message ? e.message : 'The edit failed. Try again.', status, extra);
  }
}
