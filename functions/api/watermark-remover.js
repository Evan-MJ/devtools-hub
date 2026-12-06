import { editImage, pickSize, readImageSize } from '../../libs/agnes-image.js';

// Cloudflare Pages Function: Watermark Remover
// POST /api/watermark-remover
//   Body (multipart/form-data):
//     image: <file> (required)
//     mask:  <file> (optional, manual mode; transparent pixels are repainted)
//     mode:  <string> 'auto' | 'text' | 'pattern' | 'manual'
//   Returns: the processed image bytes (Content-Type: image/png)
//   Failure: { error: "..." } as JSON
//
// The image goes to the site's Agnes image provider: with a mask it is a real inpainting
// edit (only the masked pixels change), without one the scene is re-rendered from the
// prompt. Nothing is stored here - the result is streamed straight back to the browser.

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

// The prompt carries the instruction; the provider keeps the rest of the picture.
const MODE_PROMPTS = {
  auto: 'Remove every watermark from this picture: text overlays, logos, date stamps, copyright marks and repeating grid patterns. Keep the original scene, objects, colours, lighting and framing exactly as they are, and fill the cleaned areas with the surrounding texture. Do not add any text, letters, numbers, logos or signatures.',
  text: 'Remove every text overlay, caption, subtitle, date stamp, watermark lettering and logo from this picture. Keep the original scene, objects, colours, lighting and framing exactly as they are, and fill the cleaned areas with the surrounding texture. Do not add any text, letters, numbers, logos or signatures.',
  pattern: 'Remove the repeating grid pattern, tiled watermark and semi-transparent overlay pattern from this picture. Keep the original scene, objects, colours, lighting and framing exactly as they are, and fill the cleaned areas with the surrounding texture. Do not add any text, letters, numbers, logos or signatures.',
  manual: 'Remove the marked watermark or object from this picture. Only the area marked for removal should change: fill it with the surrounding texture and continue the background naturally. Keep everything else - objects, colours, lighting and framing - exactly as it is. Do not add any text, letters, numbers, logos or signatures.'
};

const MODE_KEYS = Object.keys(MODE_PROMPTS);

function corsHeaders(extra) {
  return Object.assign({
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  }, extra || {});
}

function jsonError(msg, status, extra) {
  return new Response(JSON.stringify({ error: msg }), {
    status: status || 500,
    headers: corsHeaders(extra)
  });
}

// A file -> the data URL the provider expects, plus its pixel size when we can read it.
async function fileToDataUrl(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  const CHUNK = 8192;
  for (let i = 0; i < buf.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, buf.subarray(i, i + CHUNK));
  }
  const type = (file.type || 'image/png').split(';')[0].trim();
  return 'data:' + type + ';base64,' + btoa(bin);
}

// Read the pixel size out of the PNG/JPEG header so the output can keep the aspect ratio.

export async function onRequest({ request, env }) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }
  if (request.method !== 'POST') {
    return jsonError('Method not allowed', 405);
  }

  let formData;
  try {
    formData = await request.formData();
  } catch (e) {
    return jsonError('Invalid multipart form data', 400);
  }

  const imageFile = formData.get('image');
  const maskFile = formData.get('mask');
  const mode = MODE_KEYS.includes(formData.get('mode')) ? formData.get('mode') : 'auto';

  if (!imageFile || !(imageFile instanceof File)) {
    return jsonError('Missing image file', 422);
  }
  if (imageFile.size < 100 || imageFile.size > MAX_IMAGE_BYTES) {
    return jsonError('Image size out of range (100B-8MB)', 422);
  }
  if (!imageFile.type.startsWith('image/')) {
    return jsonError('Image must be an image file', 422);
  }

  let maskDataUrl = null;
  if (maskFile && maskFile instanceof File && maskFile.size >= 100) {
    if (maskFile.size > MAX_IMAGE_BYTES) {
      return jsonError('Mask is larger than 8 MB', 422);
    }
    maskDataUrl = await fileToDataUrl(maskFile);
  } else if (mode === 'manual') {
    return jsonError('Missing mask for manual mode', 422);
  }

  const imageBytes = new Uint8Array(await imageFile.arrayBuffer());
  const imageDataUrl = await fileToDataUrl(imageFile);
  const { width, height } = readImageSize(imageBytes);

  const prompt = MODE_PROMPTS[mode];

  try {
    const out = await editImage({
      imageDataUrl,
      maskDataUrl,
      prompt,
      size: pickSize(width, height),
      env
    });
    return new Response(out.bytes, {
      status: 200,
      headers: {
        'Content-Type': out.type || 'image/png',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*'
      }
    });
  } catch (e) {
    const status = (e && e.status) || 500;
    const extra = status === 429 ? { 'Retry-After': '30' } : {};
    return jsonError(e && e.message ? e.message : 'The watermark could not be removed. Try again.', status, extra);
  }
}
