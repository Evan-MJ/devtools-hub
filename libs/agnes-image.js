import { fetchWithTimeout } from './http.js';

// Shared client for the Agnes image provider (OpenAI-compatible).
//
// The provider is used two ways:
//   POST /v1/images/edits       image + mask -> a genuine inpainting edit
//   POST /v1/images/generations image + prompt -> the image re-rendered from the prompt
//
// The generations path is the one the site has always used (see api/ai-photo-editor.js);
// the edits path is the OpenAI-compatible inpainting contract and is preferred when a
// mask is supplied, because it is the only one that can keep the pixels outside the mask.
// Both answer with a file URL on one fixed host, which is the only host we download from.

export const AGNES_MODEL = 'agnes-image-2.1-flash';
export const AGNES_SIZES = ['1024x768', '768x1024', '1024x1024'];

const GENERATIONS_URL = 'https://apihub.agnes-ai.com/v1/images/generations';
const EDITS_URL = 'https://apihub.agnes-ai.com/v1/images/edits';
const OUTPUT_HOST = 'platform-outputs.agnes-ai.space';
const GEN_TIMEOUT_MS = 100000;
const FILE_TIMEOUT_MS = 30000;
const BUSY_RETRY_MS = 4000;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function providerKeys(env) {
  return [env.DEVTOOLS_AGNES_KEY_1, env.DEVTOOLS_AGNES_KEY_2].filter(Boolean);
}

// A data URL -> a Blob the multipart endpoint accepts.
function dataUrlToBlob(dataUrl) {
  const comma = dataUrl.indexOf(',');
  const meta = dataUrl.slice(5, comma);
  const type = (meta.split(';')[0] || 'image/png').trim();
  const bin = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

// The provider answers with a URL, or with inline base64 depending on the endpoint.
function readAnswer(d) {
  const item = d && d.data && d.data[0];
  if (item && typeof item.url === 'string' && item.url) return { url: item.url };
  if (item && typeof item.b64_json === 'string' && item.b64_json) return { b64: item.b64_json };
  if (d && typeof d.image === 'string' && d.image) return { b64: d.image };
  return null;
}

// One provider call. `makeRequest` performs the HTTP request and returns the parsed body.
async function callProvider(makeRequest, env) {
  const keys = providerKeys(env);
  if (!keys.length) throw new Error('The AI image provider is not configured.');
  let last = 'generation failed';
  let busy = false;
  for (const key of keys) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let r;
      try {
        r = await makeRequest(key);
      } catch (e) {
        last = 'The model took too long to answer. Try again.';
        break;
      }
      if (r.status === 429) {
        last = 'The image service is busy right now - try again in a moment.';
        busy = true;
        if (attempt === 0) { await sleep(BUSY_RETRY_MS); continue; }
        break;
      }
      if (!r.ok) {
        last = 'The image service answered with an error (' + r.status + ').';
        break;
      }
      let d;
      try { d = await r.json(); } catch (e) { last = 'The image service returned an unreadable answer.'; break; }
      const answer = readAnswer(d);
      if (!answer) { last = 'The image service returned no image.'; break; }
      return answer;
    }
  }
  const err = new Error(last);
  err.status = busy ? 429 : 500;
  throw err;
}

// The provider hands back a URL: fetch it, but only from the one host it is allowed to use.
async function download(url) {
  let u;
  try { u = new URL(url); } catch (e) { throw new Error('provider returned an unusable URL'); }
  if (u.protocol !== 'https:' || u.hostname !== OUTPUT_HOST) {
    throw new Error('provider returned an unexpected image host');
  }
  let r;
  try {
    r = await fetchWithTimeout(u.toString(), { headers: { 'Accept': 'image/*' } }, FILE_TIMEOUT_MS);
  } catch (e) {
    throw new Error('could not download the edited image');
  }
  if (!r.ok) throw new Error('could not download the edited image (' + r.status + ')');
  const type = (r.headers.get('content-type') || 'image/png').split(';')[0].trim();
  if (!type.startsWith('image/')) throw new Error('provider returned a file that is not an image');
  return { bytes: await r.arrayBuffer(), type: type };
}

// Pick the output size that matches the input's aspect ratio.
export function pickSize(width, height) {
  if (!width || !height) return AGNES_SIZES[0];
  const ratio = width / height;
  if (ratio > 1.2) return '1024x768';
  if (ratio < 0.83) return '768x1024';
  return '1024x1024';
}

// Read the pixel size out of the PNG/JPEG header, so the output can keep the aspect ratio.
export function readImageSize(bytes) {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
    // PNG: width and height are big-endian uint32 at offsets 16 and 20.
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    // JPEG: walk the segment list to the first SOF marker.
    let i = 2;
    while (i + 9 <= bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const marker = bytes[i + 1];
      const len = (bytes[i + 2] << 8) | bytes[i + 3];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: (bytes[i + 7] << 8) | bytes[i + 8], height: (bytes[i + 5] << 8) | bytes[i + 6] };
      }
      i += 2 + len;
    }
  }
  return { width: 0, height: 0 };
}

// Edit one image.
//
//   imageDataUrl  the source image
//   maskDataUrl   optional mask; transparent areas are the ones to repaint
//   prompt        what the edit should do
//   size          one of AGNES_SIZES
//
// Returns { bytes, type }. With a mask the edits endpoint is tried first (real
// inpainting); if it refuses the request, the generations endpoint is used instead
// and the whole image is re-rendered from the prompt.
export async function editImage({ imageDataUrl, maskDataUrl, prompt, size, env }) {
  const wanted = AGNES_SIZES.includes(size) ? size : AGNES_SIZES[0];

  if (maskDataUrl) {
    try {
      const answer = await callProvider(async (key) => {
        const form = new FormData();
        form.append('model', AGNES_MODEL);
        form.append('prompt', prompt);
        form.append('image', dataUrlToBlob(imageDataUrl), 'image.png');
        form.append('mask', dataUrlToBlob(maskDataUrl), 'mask.png');
        form.append('size', wanted);
        form.append('response_format', 'url');
        return fetchWithTimeout(EDITS_URL, {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + key },
          body: form
        }, GEN_TIMEOUT_MS);
      }, env);
      if (answer.url) return download(answer.url);
      return { bytes: b64ToBytes(answer.b64), type: 'image/png' };
    } catch (e) {
      // The edits endpoint is not usable for this request - fall through to generations.
    }
  }

  const answer = await callProvider(async (key) => fetchWithTimeout(GENERATIONS_URL, {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: AGNES_MODEL,
      prompt: prompt,
      size: wanted,
      extra_body: { image: [imageDataUrl], response_format: 'url' }
    })
  }, GEN_TIMEOUT_MS), env);

  if (answer.url) return download(answer.url);
  return { bytes: b64ToBytes(answer.b64), type: 'image/png' };
}

function b64ToBytes(b64) {
  const clean = String(b64 || '').replace(/^data:image\/\w+;base64,/, '').replace(/\s/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
