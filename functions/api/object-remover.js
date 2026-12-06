import { editImage, pickSize, readImageSize } from '../../libs/agnes-image.js';

// Cloudflare Pages Function: Object Remover (Magic Eraser)
// POST /api/object-remover
//   Body: { image: <base64 PNG bytes>, mask: <base64 PNG bytes>, prompt: string, mode: string }
//   Returns: { image: <base64 PNG bytes>, mimeType: "image/png", elapsed_sec: number }
//
// The image and the mask go to the site's Agnes image provider: with a mask it is a real
// inpainting edit (only the masked pixels change), without one the scene is re-rendered
// from the prompt. Nothing is stored here - the result is streamed straight back.

const MAX_BYTES = 8 * 1024 * 1024;

const MODE_PROMPTS = {
  generic: 'Remove the marked object and fill the area with the natural background continuation',
  person: 'Remove the marked person and fill the area with the empty natural background continuation',
  text: 'Remove the marked text, logo or watermark and fill the area with the surrounding surface',
  watermark: 'Remove the marked watermark, logo or text overlay and fill the area with the surrounding surface',
  sign: 'Remove the marked sign, logo or lettering and fill the area with the surrounding environment',
  blemish: 'Remove the marked blemish, pimple or wrinkle and fill the area with smooth natural skin',
  object: 'Remove the marked unwanted object and fill the area with natural background continuation',
  clutter: 'Remove the marked clutter and fill the area with a clean natural background'
};

const MODE_KEYS = Object.keys(MODE_PROMPTS);

function corsHeaders() {
  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  };
}

function b64ToUint8Array(b64) {
  const clean = String(b64 || '').replace(/^data:image\/\w+;base64,/, '').replace(/\s/g, '');
  const bin = atob(clean);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

function uint8ArrayToB64(uint8) {
  let bin = '';
  const CHUNK = 8192;
  for (let i = 0; i < uint8.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, uint8.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

// The provider wants a data URL; the caller may send one or bare base64.
function toDataUrl(value, type) {
  const raw = String(value || '').trim();
  if (raw.startsWith('data:')) return raw;
  return 'data:' + type + ';base64,' + raw.replace(/\s/g, '');
}

function jsonError(msg, status = 500) {
  return new Response(JSON.stringify({ error: msg }), {
    status,
    headers: corsHeaders()
  });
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

  const imageB64 = payload.image;
  const maskB64 = payload.mask;
  const mode = MODE_KEYS.includes(payload.mode) ? payload.mode : 'generic';
  const userPrompt = String(payload.prompt || '').trim();
  const finalPrompt = userPrompt
    ? userPrompt.slice(0, 400)
    : (MODE_PROMPTS[mode] + '. Keep everything else - objects, colours, lighting and framing - exactly as it is. High quality, photorealistic.');

  if (!imageB64 || typeof imageB64 !== 'string') {
    return jsonError('Missing image', 422);
  }
  if (!maskB64 || typeof maskB64 !== 'string') {
    return jsonError('Missing mask', 422);
  }

  let imageBytes, maskBytes;
  try {
    imageBytes = b64ToUint8Array(imageB64);
    maskBytes = b64ToUint8Array(maskB64);
  } catch (e) {
    return jsonError('Invalid base64: ' + e.message, 422);
  }

  if (imageBytes.length < 100 || imageBytes.length > MAX_BYTES) {
    return jsonError('Image size out of range (100B-8MB)', 422);
  }
  if (maskBytes.length < 100 || maskBytes.length > MAX_BYTES) {
    return jsonError('Mask size out of range (100B-8MB)', 422);
  }

  const { width, height } = readImageSize(imageBytes);

  const t0 = Date.now();
  try {
    const out = await editImage({
      imageDataUrl: toDataUrl(imageB64, 'image/png'),
      maskDataUrl: toDataUrl(maskB64, 'image/png'),
      prompt: finalPrompt,
      size: pickSize(width, height),
      env
    });
    const bytes = new Uint8Array(out.bytes);
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    const type = out.type || 'image/png';
    return new Response(JSON.stringify({
      image: 'data:' + type + ';base64,' + uint8ArrayToB64(bytes),
      mimeType: type,
      elapsed_sec: parseFloat(elapsed),
      bytes: bytes.length,
      mode,
      prompt: finalPrompt
    }), { status: 200, headers: corsHeaders() });
  } catch (e) {
    const status = (e && e.status) || 500;
    return jsonError(e && e.message ? e.message : 'The object could not be removed. Try again.', status);
  }
}
