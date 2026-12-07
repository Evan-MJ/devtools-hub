export async function onRequest(context) {
  const { request, env } = context;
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
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { headers, status: 405 });
  }

  try {
    const body = await request.json();
    const { text, source_lang, target_lang, use_deai } = body;

    if (!text || typeof text !== 'string') {
      return new Response(JSON.stringify({ error: 'Text is required' }), { headers, status: 422 });
    }

    if (!target_lang) {
      return new Response(JSON.stringify({ error: 'Target language is required' }), { headers, status: 422 });
    }

    if (text.length > 5000) {
      return new Response(JSON.stringify({ error: 'Text too long (max 5000 chars per request)' }), { headers, status: 422 });
    }

    const prompt = buildTranslationPrompt(text, source_lang, target_lang);
    
    const { aiChat } = await import('../../libs/ai-provider.js');
    const result = await aiChat(env, {
      messages: [
        { role: 'system', content: 'You are a professional subtitle translator. Translate accurately while preserving natural, conversational tone suitable for subtitles.' },
        { role: 'user', content: prompt }
      ],
      temperature: 0.3,
      max_tokens: 2000,
    });

    let finalText = result.content;
    if (use_deai && env.DEVTOOLS_DEAI_KEY) {
      try {
        finalText = await humanizeWithDeAI(result.content, env);
      } catch (e) {
        console.warn('DeAI humanization failed, using original translation:', e.message);
      }
    }

    return new Response(JSON.stringify({
      translated_text: finalText,
      original_text: text,
      source_lang: source_lang || 'auto',
      target_lang: target_lang,
      model: result.model
    }), { headers });

  } catch (e) {
    console.error('Translation error:', e);
    return new Response(JSON.stringify({ error: e.message || 'Translation failed' }), { headers, status: 500 });
  }
}

function buildTranslationPrompt(text, sourceLang, targetLang) {
  const langNames = {
    'en': 'English', 'es': 'Spanish', 'fr': 'French', 'de': 'German',
    'zh-CN': 'Chinese (Simplified)', 'zh-TW': 'Chinese (Traditional)',
    'ja': 'Japanese', 'ko': 'Korean', 'pt': 'Portuguese', 'it': 'Italian',
    'ru': 'Russian', 'ar': 'Arabic', 'hi': 'Hindi', 'nl': 'Dutch',
    'pl': 'Polish', 'tr': 'Turkish', 'vi': 'Vietnamese', 'id': 'Indonesian',
    'th': 'Thai', 'sv': 'Swedish', 'da': 'Danish', 'no': 'Norwegian',
    'fi': 'Finnish', 'cs': 'Czech', 'hu': 'Hungarian', 'ro': 'Romanian',
    'el': 'Greek', 'he': 'Hebrew', 'uk': 'Ukrainian', 'bg': 'Bulgarian',
    'hr': 'Croatian', 'sk': 'Slovak', 'sl': 'Slovenian', 'et': 'Estonian',
    'lv': 'Latvian', 'lt': 'Lithuanian', 'ms': 'Malay', 'tl': 'Tagalog',
    'fa': 'Persian', 'bn': 'Bengali', 'ta': 'Tamil', 'te': 'Telugu',
    'mr': 'Marathi', 'gu': 'Gujarati', 'kn': 'Kannada', 'ml': 'Malayalam',
    'pa': 'Punjabi', 'am': 'Amharic', 'sw': 'Swahili', 'zu': 'Zulu',
  };

  const targetName = langNames[targetLang] || targetLang;
  const sourceName = sourceLang ? (langNames[sourceLang] || sourceLang) : 'auto-detected';

  return `Translate the following subtitle text from ${sourceName} to ${targetLang}. 

CRITICAL RULES:
1. Preserve ALL formatting, line breaks, and structure exactly
2. Do NOT add explanations, notes, or commentary
3. Do NOT translate proper names, technical terms, or brand names unless they have standard translations
4. Keep the tone natural and conversational (subtitle style)
5. Return ONLY the translated text, nothing else

Text to translate:
${text}`;
}

async function humanizeWithDeAI(text, env) {
  const response = await fetch('https://deai.029101.xyz/humanize', {
    method: 'POST',
    headers: {
      'X-API-Key': env.DEVTOOLS_DEAI_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      text: text,
      mode: 'balanced',
      adversarial: false,
      wait: true,
    }),
  });

  if (!response.ok) {
    throw new Error(`DeAI API error: ${response.status}`);
  }

  const data = await response.json();
  return data.result || text;
}
