import { resolveModelId } from '../../libs/ai-provider.js';
import { fetchWithTimeout, extractJson } from '../../libs/http.js';

// Excel Formula Generator & Explainer API
//
// Modes:
//   - generate: natural language -> working formula + explanation + sample test data
//   - explain:  pasted formula -> plain-English breakdown of every part
//
// Multi-provider fallback: Groq -> NVIDIA -> Agnes (mirrors ai-email-writer.js).
// The explanation is post-processed through the DeAI service (DEVTOOLS_DEAI_KEY) so it
// reads like a person wrote it; any DeAI failure or empty result falls back to the raw
// LLM text, so the tool always returns something usable.
//
// Env: DEVTOOLS_GROQ_API_KEY / DEVTOOLS_NVIDIA_KEY_1 / DEVTOOLS_AGNES_KEY_1 /
//      DEVTOOLS_AGNES_KEY_2 / DEVTOOLS_DEAI_KEY

const CORS_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

const PROVIDERS = [
  {
    name: 'groq',
    url: 'https://api.groq.com/openai/v1/chat/completions',
    base: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-120b',
    envKey: 'DEVTOOLS_GROQ_API_KEY',
    maxTokens: 2000
  },
  {
    name: 'nvidia1',
    url: 'https://integrate.api.nvidia.com/v1/chat/completions',
    base: 'https://integrate.api.nvidia.com/v1',
    envKey: 'DEVTOOLS_NVIDIA_KEY_1',
    maxTokens: 2000
  },
  {
    name: 'agnes1',
    url: 'https://apihub.agnes-ai.com/v1/chat/completions',
    base: 'https://apihub.agnes-ai.com/v1',
    model: 'agnes-2.0-flash',
    envKey: 'DEVTOOLS_AGNES_KEY_1',
    maxTokens: 2000
  },
  {
    name: 'agnes2',
    url: 'https://apihub.agnes-ai.com/v1/chat/completions',
    base: 'https://apihub.agnes-ai.com/v1',
    model: 'agnes-2.0-flash',
    envKey: 'DEVTOOLS_AGNES_KEY_2',
    maxTokens: 2000
  }
];

const APPS = {
  excel: 'Microsoft Excel',
  sheets: 'Google Sheets'
};

function buildSystemPrompt(mode, app) {
  const appName = APPS[app] || APPS.excel;
  const common = `You are a precise ${appName} formula expert. You only use functions that genuinely exist in ${appName}. Never invent a function name. Never reference sheet names or named ranges the user did not mention - use plain cell ranges.

RULES:
- Return a valid JSON object as the entire reply. No markdown fences, no prose outside the JSON.
- Use commas as argument separators (the en-US / decimal-point locale).
- Use commas as argument separators (the en-US / decimal-point locale).
- Wrap text literals in double quotes, and escape any double quote inside a string as \\\\".
- Keep formulas under 200 characters where possible.
- When you reference columns in sample data, use A1-style references that match the column order you give in the "sample" field.`;

  if (mode === 'generate') {
    return common + `

The user describes a calculation in plain English. Produce exactly one JSON object:
{
  "formula": "<the complete formula, no leading = unless needed by context>",
  "how_it_works": "<3-5 short plain-English sentences, one per idea, explaining how the formula achieves the request. No bullet points, no 'In summary'. No em dashes.>",
  "sample": "<a small pipe-separated table with a header row and 3-4 data rows that exercises the formula, e.g. 'Name|Score\\nAlice|87\\nBob|92'. Use \\n for new lines inside the string.>",
  "caveat": "<one sentence on the main limitation or edge case the user must check before pasting it into their own sheet, or an empty string if there is none>"
}`;
  }
  return common + `

The user pasted an existing formula and wants to understand it. Produce exactly one JSON object:
{
  "formula": "<the formula exactly as pasted>",
  "how_it_works": "<3-5 short plain-English sentences walking through the formula piece by piece, in the order the spreadsheet evaluates it. No bullet points. No em dashes.>",
  "parts": [
    {"token": "<the exact fragment, e.g. SUMIF(range,criteria)>", "what_it_does": "<one sentence on what this fragment does in this formula>"}
  ],
  "caveat": "<one sentence on the most likely way this formula breaks in the user's own data, or an empty string>"
}`;
}

function buildUserPrompt(mode, body) {
  const app = APPS[body.app] || APPS.excel;
  if (mode === 'generate') {
    return `App: ${app}\nRequest: ${body.description}\n\nReturn the JSON object only.`;
  }
  return `App: ${app}\nPasted formula: ${body.formula}\n\nReturn the JSON object only.`;
}

async function callAI(env, systemPrompt, userPrompt) {
  const errors = [];
  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ];
  for (const provider of PROVIDERS) {
    const apiKey = env[provider.envKey];
    if (!apiKey || apiKey === 'NOT_SET') continue;
    try {
      const body = {
        model: await resolveModelId(provider, apiKey),
        messages,
        temperature: 0.2,
        max_tokens: provider.maxTokens
      };
      // Only Groq's gpt-oss build rejects the json_object response_format when the
      // prompt does not contain the literal word "json" in a recognised slot; the
      // other three providers (NVIDIA, Agnes) do not implement response_format at all
      // and would return HTTP 400 on it. So gate it per-provider, mirroring
      // ai-content-optimizer.js.
      if (provider.name === 'groq') {
        body.response_format = { type: 'json_object' };
      }
      const response = await fetchWithTimeout(provider.url, {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + apiKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      }, 90000);
      if (response.status === 429) {
        errors.push(provider.name + ': rate_limited');
        await new Promise(r => setTimeout(r, 1200));
        continue;
      }
      if (!response.ok) {
        const errTxt = await response.text().catch(() => '');
        errors.push(provider.name + ': HTTP ' + response.status + ' ' + errTxt.substring(0, 80));
        continue;
      }
      const data = await response.json();
      const content = data?.choices?.[0]?.message?.content;
      if (content) return { content, provider: provider.name };
      errors.push(provider.name + ': empty');
    } catch (e) {
      errors.push(provider.name + ': ' + (e.message || 'unknown'));
    }
  }
  throw new Error('All AI providers failed: ' + errors.join(' | '));
}

function parseAiJson(raw) {
  // The model is asked for JSON only, but strip a stray fence or leading prose before parsing.
  let text = String(raw || '').trim();
  const fence = text.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) text = text.slice(start, end + 1);
  const obj = JSON.parse(text);
  return {
    formula: String(obj.formula || '').trim(),
    how_it_works: String(obj.how_it_works || '').trim(),
    sample: String(obj.sample || '').trim(),
    caveat: String(obj.caveat || '').trim(),
    parts: Array.isArray(obj.parts) ? obj.parts.map(p => ({
      token: String(p.token || ''),
      what_it_does: String(p.what_it_does || '')
    })) : []
  };
}

// DeAI: humanize the explanation so it does not read like an LLM wrote it.
// Any failure, timeout, empty result or missing key returns the original text untouched,
// so the caller always has something to show.
async function humanize(env, text) {
  if (!env.DEVTOOLS_DEAI_KEY || !text || text.length < 20) return { text, deai_used: false };
  try {
    const response = await fetchWithTimeout('https://deai.029101.xyz/humanize', {
      method: 'POST',
      headers: {
        'X-API-Key': env.DEVTOOLS_DEAI_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ text, mode: 'balanced', multi_run: 1, adversarial: false, wait: true })
    }, 45000);
    if (!response.ok) return { text, deai_used: false };
    const data = await response.json();
    if (data && typeof data.result === 'string' && data.result.trim()) {
      return { text: data.result.trim(), deai_used: true };
    }
    return { text, deai_used: false };
  } catch (e) {
    return { text, deai_used: false };
  }
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (request.method === 'GET') {
    return new Response(JSON.stringify({
      tool: 'excel-formula-generator',
      modes: ['generate', 'explain'],
      providers: PROVIDERS.map(p => p.name)
    }), { headers: CORS_HEADERS });
  }

  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { headers: CORS_HEADERS, status: 405 });
  }

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), { headers: CORS_HEADERS, status: 400 });
  }

  const mode = body.mode === 'explain' ? 'explain' : 'generate';
  const app = APPS[body.app] ? body.app : 'excel';

  if (mode === 'generate') {
    const description = String(body.description || '').trim();
    if (!description) {
      return new Response(JSON.stringify({ error: 'description is required' }), { headers: CORS_HEADERS, status: 422 });
    }
    if (description.length > 2000) {
      return new Response(JSON.stringify({ error: 'description is too long (max 2000 chars)' }), { headers: CORS_HEADERS, status: 422 });
    }
  } else {
    const formula = String(body.formula || '').trim();
    if (!formula) {
      return new Response(JSON.stringify({ error: 'formula is required' }), { headers: CORS_HEADERS, status: 422 });
    }
    if (formula.length > 1000) {
      return new Response(JSON.stringify({ error: 'formula is too long (max 1000 chars)' }), { headers: CORS_HEADERS, status: 422 });
    }
  }

  try {
    const systemPrompt = buildSystemPrompt(mode, app);
    const userPrompt = buildUserPrompt(mode, body);
    const { content, provider } = await callAI(env, systemPrompt, userPrompt);
    const parsed = parseAiJson(content);

    const { text: how_it_works, deai_used } = await humanize(env, parsed.how_it_works);

    const result = {
      mode,
      app,
      formula: parsed.formula,
      how_it_works,
      sample: parsed.sample,
      caveat: parsed.caveat,
      parts: parsed.parts,
      provider,
      deai_used
    };

    if (!result.formula) {
      return new Response(JSON.stringify({ error: 'AI returned an empty formula', result }), { headers: CORS_HEADERS, status: 502 });
    }

    return new Response(JSON.stringify(result), { headers: CORS_HEADERS });
  } catch (e) {
    console.error('excel-formula-generator error:', e.message);
    return new Response(JSON.stringify({ error: e.message || 'Generation failed' }), { headers: CORS_HEADERS, status: 500 });
  }
}
