export async function onRequest(context) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  };

  if (context.request.method === 'OPTIONS') {
    return new Response(null, { headers, status: 204 });
  }

  if (context.request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { headers, status: 405 });
  }

  try {
    const { description, flavor = 'javascript', flags = 'g' } = await context.request.json();

    if (!description || typeof description !== 'string') {
      return new Response(JSON.stringify({ error: 'Description is required' }), { headers, status: 422 });
    }

    if (description.length > 2000) {
      return new Response(JSON.stringify({ error: 'Description too long (max 2000 chars)' }), { headers, status: 422 });
    }

    const regex = await generateRegexWithAI(description, flavor, flags, context.env);
    const explanation = await generateExplanationWithAI(regex, description, flavor, context.env);

    return new Response(JSON.stringify({ regex, explanation }), { headers });
  } catch (e) {
    console.error('Regex generator error:', e);
    return new Response(JSON.stringify({ error: e.message || 'Generation failed' }), { headers, status: 500 });
  }
}

function buildSystemPrompt(flavor) {
  return `You are an expert in regular expressions. Generate a precise, working regex for the ${flavor} flavor based on the user's natural language description.

Rules:
1. Output ONLY the regex pattern (no delimiters, no flags, no explanations, no markdown)
2. Use ${flavor}-specific syntax (e.g., named groups: JavaScript/Python use ?<name>, Python/PCRE use ?P<name>)
3. Handle edge cases mentioned in the description
4. Make it as precise as possible - avoid over-matching
5. Use anchors (^ $) when the description implies full string matching
6. Return raw regex only, no markdown, no code fences

Common flavor differences:
- JavaScript: \\d \\w \\s, named groups: (?<name>...), lookbehind: (?<=...), Unicode flag: u
- Python: \\d \\w \\s, named groups: (?P<name>...), lookbehind: (?<=...), full Unicode by default
- PCRE: \\d \\w \\s, named groups: (?P<name>...), lookbehind: (?<=...), recursive: (?R)
- Go (RE2): \\d \\w \\s, NO lookbehind, NO named groups, NO recursion, NO backreferences
- Java: \\\\d \\\\w \\\\s (double escape in strings), named groups: (?<name>...), lookbehind: (?<=...)
- Rust: \\d \\w \\s, named groups: (?<name>...), lookbehind: (?<=...), full Unicode`;
}

async function generateRegexWithAI(description, flavor, flags, env) {
  const systemPrompt = buildSystemPrompt(flavor);
  const userPrompt = `Description: "${description}"
Flavor: ${flavor}
Flags user wants: ${flags}

Generate the regex pattern:`;

  // Try dynamic import of ai-provider.js with fallback
  let aiChat = null;
  try {
    const mod = await import('../../libs/ai-provider.js');
    aiChat = mod.aiChat;
  } catch (e) {
    console.warn('ai-provider.js import failed, using rule-based fallback:', e.message);
  }

  if (aiChat) {
    try {
      const ai = await aiChat(env, {
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        temperature: 0.1,
        max_tokens: 500
      });

      const regex = cleanRegex(ai.content);
      
      if (regex && regex.length > 0 && regex.length < 500 && looksLikeRegex(regex)) {
        return regex;
      }
    } catch (e) {
      console.warn('aiChat failed, using rule-based fallback:', e.message);
    }
  }

  // Final fallback: rule-based generation
  return generateRuleBasedRegex(description, flavor);
}

function looksLikeRegex(str) {
  if (str.includes(' ') && !str.includes('\\s')) return false;
  if (str.length > 300) return false;
  return /[.*+?^${}()|[\]\\]/.test(str);
}

function cleanRegex(str) {
  str = str.replace(/^```[a-z]*\n?/, '').replace(/\n?```$/, '');
  str = str.replace(/^\/([\s\S]*)\/[gimsu]*$/, '$1');
  return str.trim();
}

function generateRuleBasedRegex(description, flavor) {
  const desc = description.toLowerCase();
  
  if (desc.includes('email') || desc.includes('e-mail')) {
    return '^[a-zA-Z0-9.!#$%&’*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)*$';
  }
  
  if (desc.includes('url') || desc.includes('http') || desc.includes('link')) {
    return '^https?://(?:[a-zA-Z0-9-]+\\.)+[a-zA-Z]{2,}(?:/[^\\s]*)?$';
  }
  
  if (desc.includes('phone') && (desc.includes('us') || desc.includes('america') || desc.includes('(555)') || desc.includes('555-'))) {
    return '^\\(?([0-9]{3})\\)?[-.\\s]?([0-9]{3})[-.\\s]?([0-9]{4})$';
  }
  
  if (desc.includes('phone') && (desc.includes('international') || desc.includes('e.164') || desc.includes('e164'))) {
    return '^\\+?[1-9]\\d{1,14}$';
  }
  
  if (desc.includes('date') && (desc.includes('yyyy-mm-dd') || desc.includes('iso') || desc.includes('2024-') || desc.includes('2025-'))) {
    return '^\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])$';
  }
  
  if (desc.includes('date') && (desc.includes('dd/mm/yyyy') || desc.includes('european') || desc.includes('uk'))) {
    return '^(?:0[1-9]|[12]\\d|3[01])/(?:0[1-9]|1[0-2])/\\d{4}$';
  }
  
  if (desc.includes('time') || desc.includes('hh:mm') || desc.includes('24h')) {
    return '^(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d)?$';
  }
  
  if (desc.includes('ipv4') || (desc.includes('ip') && desc.includes('v4')) || (desc.includes('ip address') && desc.includes('dot'))) {
    return '^(?:(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)$';
  }
  
  if (desc.includes('ipv6') || (desc.includes('ip') && desc.includes('v6'))) {
    return '^((?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|::(?:[0-9a-fA-F]{1,4}:){0,6}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4})?::(?:[0-9a-fA-F]{1,4}:){0,5}[0-9a-fA-F]{1,4})$';
  }
  
  if (desc.includes('mac') && desc.includes('address')) {
    return '^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$';
  }
  
  if (desc.includes('hex') && desc.includes('color')) {
    return '^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$';
  }
  
  if (desc.includes('rgb') && desc.includes('color')) {
    return '^rgb\\(\\s*(\\d{1,3})\\s*,\\s*(\\d{1,3})\\s*,\\s*(\\d{1,3})\\s*\\)$';
  }
  
  if (desc.includes('credit') && desc.includes('card')) {
    return '^(?:4[0-9]{12}(?:[0-9]{3})?|5[1-5][0-9]{14}|3[47][0-9]{13}|3(?:0[0-5]|[68][0-9])[0-9]{11}|6(?:011|5[0-9]{2})[0-9]{12})$';
  }
  
  if (desc.includes('isbn')) {
    return '^(?:97[89])[0-9]{10}$';
  }
  
  if (desc.includes('uuid') && (desc.includes('v4') || desc.includes('version 4'))) {
    return '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
  }
  
  if (desc.includes('slug') || desc.includes('url segment') || desc.includes('url slug')) {
    return '^[a-z0-9]+(?:-[a-z0-9]+)*$';
  }
  
  if (desc.includes('password') && desc.includes('strong')) {
    return '^(?=.*[a-z])(?=.*[A-Z])(?=.*\\d)(?=.*[@$!%*?&])[A-Za-z\\d@$!%*?&]{8,}$';
  }
  
  if (desc.includes('base64')) {
    return '^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$';
  }
  
  if (desc.includes('jwt') || desc.includes('json web token')) {
    return '^[A-Za-z0-9-_=]+\\.[A-Za-z0-9-_=]+\\.?[A-Za-z0-9-_.+/=]*$';
  }
  
  if (desc.includes('semantic') && desc.includes('version') || desc.includes('semver')) {
    return '^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-((?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\\+([0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*))?$';
  }
  
  if (desc.includes('css') && (desc.includes('class') || desc.includes('id') || desc.includes('identifier'))) {
    return '^[a-zA-Z][a-zA-Z0-9_-]*$';
  }
  
  if (desc.includes('html') && desc.includes('tag')) {
    return '^<([a-z][a-z0-9]*)\\b[^>]*>(?:(?!<\\1>).)*</\\1>|<([a-z][a-z0-9]*)\\b[^>]*/?>';
  }
  
  if (desc.includes('json')) {
    return '^\\s*(\\[.*\\]|\\{.*\\})\\s*$';
  }

  return '\\b\\w+\\b';
}

async function generateExplanationWithAI(regex, description, flavor, env) {
  const systemPrompt = `You are a regex expert. Explain the given regular expression in simple, human-readable terms. Break down each part and explain what it matches. Use HTML formatting with <code> for regex parts. Keep it concise but thorough.`;

  const userPrompt = `Regex: ${regex}
Description: "${description}"
Flavor: ${flavor}

Explain this regex in HTML format with <code> tags for regex elements.`;

  // Try aiChat first
  let aiChat = null;
  try {
    const mod = await import('../../libs/ai-provider.js');
    aiChat = mod.aiChat;
  } catch (e) {
    console.warn('ai-provider.js import failed for explanation:', e.message);
  }

  if (aiChat) {
    try {
      const ai = await aiChat(env, {
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        temperature: 0.3,
        max_tokens: 800
      });

      const explanation = ai.content?.trim();
      if (explanation && explanation.length > 50) {
        return explanation;
      }
    } catch (e) {
      console.warn('aiChat explanation failed:', e.message);
    }
  }

  return generateBasicExplanation(regex);
}

function generateBasicExplanation(regex) {
  const parts = [];
  
  if (regex.startsWith('^')) parts.push('<code>^</code> - Start of string');
  if (regex.endsWith('$')) parts.push('<code>$</code> - End of string');
  
  const charClasses = regex.match(/\[[^\]]+\]/g) || [];
  charClasses.forEach(cc => {
    parts.push(`<code>${escapeHtml(cc)}</code> - Character class`);
  });
  
  const quantifiers = regex.match(/[.*+?]|\{\d+(?:,\d*)?\}/g) || [];
  quantifiers.forEach(q => {
    const meaning = q === '*' ? 'zero or more' : q === '+' ? 'one or more' : q === '?' ? 'zero or one' : q;
    parts.push(`<code>${escapeHtml(q)}</code> - ${meaning}`);
  });
  
  const groups = regex.match(/\([^)]+\)/g) || [];
  groups.forEach((g, i) => {
    if (g.startsWith('(?:')) {
      parts.push(`<code>${escapeHtml(g)}</code> - Non-capturing group`);
    } else if (g.startsWith('(?<') || g.startsWith('(?P<')) {
      parts.push(`<code>${escapeHtml(g)}</code> - Named capture group`);
    } else {
      parts.push(`<code>${escapeHtml(g)}</code> - Capture group $${i+1}`);
    }
  });
  
  if (regex.includes('|')) {
    parts.push('<code>|</code> - Alternation (OR)');
  }
  
  const escaped = regex.match(/\\[dwsDWSbB]/g) || [];
  const escapedMeaning = { '\\d': 'digit (0-9)', '\\w': 'word char (a-z, A-Z, 0-9, _)', '\\s': 'whitespace', '\\D': 'non-digit', '\\W': 'non-word', '\\S': 'non-whitespace', '\\b': 'word boundary', '\\B': 'non-word boundary' };
  escaped.forEach(e => {
    parts.push(`<code>${e}</code> - ${escapedMeaning[e] || 'escaped character'}`);
  });

  if (parts.length === 0) {
    return '<p>This regex matches the pattern: <code>' + escapeHtml(regex) + '</code></p>';
  }

  return '<ul>' + parts.map(p => '<li>' + p + '</li>').join('') + '</ul>';
}

function escapeHtml(str) {
  return str.replace(/&/g, '&').replace(/</g, '<').replace(/>/g, '>').replace(/"/g, '"').replace(/'/g, "\'");
}
