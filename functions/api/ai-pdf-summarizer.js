import { aiChat } from '../../libs/ai-provider.js';

const DEAI_API_URL = 'https://deai.029101.xyz/humanize';
const DEAI_SCORE_URL = 'https://deai.029101.xyz/score';

async function callDeAI(text, env) {
  const apiKey = env.DEVTOOLS_DEAI_KEY;
  if (!apiKey) {
    console.warn('DEVTOOLS_DEAI_KEY not configured, skipping DeAI humanization');
    return { success: false, reason: 'no_key', text };
  }

  try {
    const response = await fetch(DEAI_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey
      },
      body: JSON.stringify({
        text: text,
        mode: 'balanced',
        adversarial: true,
        wait: true
      }),
      signal: AbortSignal.timeout(120000)
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error('DeAI HTTP ' + response.status + ': ' + errText.substring(0, 200));
    }

    const data = await response.json();
    return { success: true, text: data.result, originalScore: data.original_score, newScore: data.new_score };
  } catch (e) {
    console.error('DeAI humanization failed:', e);
    return { success: false, reason: e.message, text };
  }
}

export async function onRequest({ request, env }) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  };

  if (request.method === 'OPTIONS') {
    return new Response(null, { headers, status: 204 });
  }

  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers
    });
  }

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
      status: 400,
      headers
    });
  }

  const userText = typeof body.text === 'string' ? body.text : null;
  const systemPrompt = typeof body.systemPrompt === 'string' ? body.systemPrompt : 'You are an expert document summarizer. Create clear, accurate summaries.';
  const humanize = body.humanize === true;
  const length = typeof body.length === 'string' ? body.length : 'standard';
  const focus = typeof body.focus === 'string' ? body.focus : 'general';

  if (!userText || !userText.trim()) {
    return new Response(JSON.stringify({ error: 'No text provided for summarization' }), {
      status: 400,
      headers
    });
  }

  if (userText.length > 60000) {
    return new Response(JSON.stringify({ error: 'Input text too long. Maximum 60000 characters.' }), {
      status: 400,
      headers
    });
  }

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userText }
  ];

  try {
    const ai = await aiChat(env, {
      messages: messages,
      temperature: 0.3,
      max_tokens: 2048
    });

    let summary = ai.content;
    let humanized = false;
    let deaiInfo = null;

    if (humanize && summary && summary.length > 50) {
      const deaiResult = await callDeAI(summary, env);
      if (deaiResult.success && deaiResult.text) {
        summary = deaiResult.text;
        humanized = true;
        deaiInfo = {
          originalScore: deaiResult.originalScore,
          newScore: deaiResult.newScore
        };
      }
    }

    return new Response(JSON.stringify({
      summary: summary,
      provider: ai.provider,
      model: ai.model,
      label: ai.model + ' (' + ai.provider + ')',
      humanized: humanized,
      deai: deaiInfo,
      length: length,
      focus: focus
    }), { headers });
  } catch (error) {
    return new Response(JSON.stringify({
      error: error.message
    }), {
      status: 503,
      headers
    });
  }
}
