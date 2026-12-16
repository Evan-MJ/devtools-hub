export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const targetUrl = url.searchParams.get('url');

  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  };

  if (request.method === 'OPTIONS') {
    return new Response(null, { headers, status: 204 });
  }

  if (!targetUrl) {
    return new Response(JSON.stringify({ error: 'Missing url parameter' }), { headers, status: 400 });
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(targetUrl);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error('Invalid protocol');
    }
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid URL format' }), { headers, status: 400 });
  }

  if (isPrivateOrLocal(parsedUrl.hostname)) {
    return new Response(JSON.stringify({ error: 'Cannot scan private or local addresses' }), { headers, status: 400 });
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    const response = await fetch(targetUrl, {
      method: 'HEAD',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'DevTools Hub Security Headers Scanner/1.0'
      }
    });

    clearTimeout(timeoutId);

    const responseHeaders = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key.toLowerCase()] = value;
    });

    const analysis = analyzeHeaders(responseHeaders, parsedUrl.protocol === 'https:');
    const grade = calculateGrade(analysis);

    return new Response(JSON.stringify({
      url: targetUrl,
      grade: grade.letter,
      gradeDescription: grade.description,
      headers: analysis,
      rawHeaders: responseHeaders
    }), { headers });

  } catch (error) {
    if (error.name === 'AbortError') {
      return new Response(JSON.stringify({ error: 'Request timeout (15s)' }), { headers, status: 504 });
    }
    return new Response(JSON.stringify({ error: 'Failed to fetch: ' + error.message }), { headers, status: 500 });
  }
}

function isPrivateOrLocal(hostname) {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.local') || lower === 'localhost.localdomain') return true;
  if (lower.startsWith('127.') || lower.startsWith('10.') || lower.startsWith('192.168.')) return true;
  if (lower.match(/^172\.(1[6-9]|2[0-9]|3[0-1])\./)) return true;
  if (lower.startsWith('169.254.')) return true;
  if (lower.startsWith('::1') || lower.startsWith('fe80:')) return true;
  if (lower.match(/\.internal$/)) return true;
  return false;
}

function analyzeHeaders(headers, isHttps) {
  const checks = [
    checkCSP(headers),
    checkHSTS(headers, isHttps),
    checkXFrameOptions(headers),
    checkXContentTypeOptions(headers),
    checkReferrerPolicy(headers),
    checkPermissionsPolicy(headers),
    checkCOEP(headers),
    checkCOOP(headers),
    checkCORP(headers)
  ];

  return checks;
}

function checkCSP(headers) {
  const csp = headers['content-security-policy'] || headers['content-security-policy-report-only'];
  if (!csp) {
    return {
      name: 'Content-Security-Policy',
      status: 'Missing',
      value: null,
      recommendation: "Add CSP header: Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      explanation: 'CSP prevents XSS attacks by controlling which resources can be loaded. Start with a restrictive policy and adjust as needed.'
    };
  }

  const hasUnsafeInline = csp.includes("'unsafe-inline'");
  const hasUnsafeEval = csp.includes("'unsafe-eval'");
  const hasFrameAncestors = csp.includes('frame-ancestors');
  const hasDefaultSrc = csp.includes('default-src');
  const hasUpgradeInsecure = csp.includes('upgrade-insecure-requests');

  let status = 'Present';
  let recommendation = null;
  let explanation = 'CSP is configured. ';

  if (hasUnsafeInline || hasUnsafeEval) {
    status = 'Weak';
    recommendation = "Remove 'unsafe-inline' and 'unsafe-eval'. Use nonces or hashes for inline scripts/styles.";
    explanation += 'WARNING: Contains unsafe-inline or unsafe-eval which weakens protection.';
  } else if (!hasFrameAncestors) {
    status = 'Weak';
    recommendation = "Add 'frame-ancestors 'none'' to prevent clickjacking.";
    explanation += 'Missing frame-ancestors directive.';
  } else {
    explanation += 'Well configured with no unsafe directives.';
  }

  if (!hasUpgradeInsecure && isHttps) {
    if (status === 'Present') status = 'Weak';
    recommendation = (recommendation ? recommendation + '; ' : '') + "Add 'upgrade-insecure-requests' to auto-upgrade HTTP to HTTPS.";
  }

  return {
    name: 'Content-Security-Policy',
    status,
    value: csp,
    recommendation,
    explanation
  };
}

function checkHSTS(headers, isHttps) {
  const hsts = headers['strict-transport-security'];
  if (!hsts) {
    if (!isHttps) {
      return {
        name: 'Strict-Transport-Security',
        status: 'N/A (HTTP)',
        value: null,
        recommendation: 'Enable HTTPS first, then add HSTS header.',
        explanation: 'HSTS only applies to HTTPS sites. Enable HTTPS to use HSTS.'
      };
    }
    return {
      name: 'Strict-Transport-Security',
      status: 'Missing',
      value: null,
      recommendation: 'Add HSTS header: Strict-Transport-Security: max-age=31536000; includeSubDomains; preload',
      explanation: 'HSTS forces browsers to use HTTPS, preventing SSL stripping attacks. Use max-age of at least 1 year (31536000 seconds).'
    };
  }

  const maxAgeMatch = hsts.match(/max-age=(\d+)/);
  const maxAge = maxAgeMatch ? parseInt(maxAgeMatch[1]) : 0;
  const hasIncludeSubDomains = hsts.includes('includesubdomains');
  const hasPreload = hsts.includes('preload');

  let status = 'Present';
  let recommendation = null;
  let explanation = 'HSTS is configured. ';

  if (maxAge < 31536000) {
    status = 'Weak';
    recommendation = 'Increase max-age to at least 31536000 (1 year). Current: ' + maxAge;
    explanation += 'WARNING: max-age is less than 1 year.';
  } else {
    explanation += 'max-age is sufficient (>= 1 year). ';
  }

  if (!hasIncludeSubDomains) {
    if (status === 'Present') status = 'Weak';
    recommendation = (recommendation ? recommendation + '; ' : '') + 'Add includeSubDomains to protect all subdomains.';
    explanation += 'Missing includeSubDomains. ';
  }

  if (!hasPreload) {
    if (status === 'Present') status = 'Weak';
    recommendation = (recommendation ? recommendation + '; ' : '') + 'Consider adding preload for HSTS preload list submission.';
    explanation += 'Not on HSTS preload list. ';
  }

  if (status === 'Present') {
    explanation += 'Well configured with long max-age, includeSubDomains, and preload.';
  }

  return {
    name: 'Strict-Transport-Security',
    status,
    value: hsts,
    recommendation,
    explanation
  };
}

function checkXFrameOptions(headers) {
  const xfo = headers['x-frame-options'];
  if (!xfo) {
    return {
      name: 'X-Frame-Options',
      status: 'Missing',
      value: null,
      recommendation: 'Add X-Frame-Options: DENY (or SAMEORIGIN if you need to frame your own pages)',
      explanation: 'X-Frame-Options prevents clickjacking by controlling whether your site can be framed. DENY is most secure.'
    };
  }

  const value = xfo.toUpperCase();
  let status = 'Present';
  let recommendation = null;
  let explanation = 'X-Frame-Options is set to ' + value + '. ';

  if (value === 'DENY') {
    explanation += 'Optimal: completely prevents framing.';
  } else if (value === 'SAMEORIGIN') {
    explanation += 'Allows framing only by same origin. Consider DENY for maximum protection.';
  } else if (value.startsWith('ALLOW-FROM')) {
    status = 'Weak';
    recommendation = 'ALLOW-FROM is deprecated. Use CSP frame-ancestors instead.';
    explanation += 'WARNING: ALLOW-FROM is deprecated and not supported in all browsers.';
  } else {
    status = 'Weak';
    recommendation = 'Use DENY or SAMEORIGIN. Unknown value: ' + value;
    explanation += 'WARNING: Non-standard value.';
  }

  return {
    name: 'X-Frame-Options',
    status,
    value: xfo,
    recommendation,
    explanation
  };
}

function checkXContentTypeOptions(headers) {
  const xcto = headers['x-content-type-options'];
  if (!xcto) {
    return {
      name: 'X-Content-Type-Options',
      status: 'Missing',
      value: null,
      recommendation: 'Add X-Content-Type-Options: nosniff',
      explanation: 'Prevents browsers from MIME-sniffing a response away from the declared content-type, reducing drive-by download risks.'
    };
  }

  return {
    name: 'X-Content-Type-Options',
    status: xcto.toLowerCase() === 'nosniff' ? 'Present' : 'Weak',
    value: xcto,
    recommendation: xcto.toLowerCase() === 'nosniff' ? null : 'Use "nosniff" (only valid value)',
    explanation: xcto.toLowerCase() === 'nosniff' ? 'Correctly set to nosniff, preventing MIME type sniffing.' : 'Invalid value. Only "nosniff" is valid.'
  };
}

function checkReferrerPolicy(headers) {
  const rp = headers['referrer-policy'];
  if (!rp) {
    return {
      name: 'Referrer-Policy',
      status: 'Missing',
      value: null,
      recommendation: 'Add Referrer-Policy: strict-origin-when-cross-origin (or stricter: no-referrer, same-origin)',
      explanation: 'Controls how much referrer information is sent with requests. Protects user privacy.'
    };
  }

  const value = rp.toLowerCase();
  const goodPolicies = ['no-referrer', 'no-referrer-when-downgrade', 'same-origin', 'strict-origin', 'strict-origin-when-cross-origin'];
  const isGood = goodPolicies.some(p => value.includes(p));

  return {
    name: 'Referrer-Policy',
    status: isGood ? 'Present' : 'Weak',
    value: rp,
    recommendation: isGood ? null : 'Use a privacy-respecting policy like strict-origin-when-cross-origin',
    explanation: isGood ? 'Good privacy policy: ' + value : 'Policy may leak too much referrer information: ' + value
  };
}

function checkPermissionsPolicy(headers) {
  const pp = headers['permissions-policy'] || headers['feature-policy'];
  if (!pp) {
    return {
      name: 'Permissions-Policy',
      status: 'Missing',
      value: null,
      recommendation: 'Add Permissions-Policy: geolocation=(), microphone=(), camera=(), payment=(), usb=()',
      explanation: 'Controls which browser features and APIs can be used. Restricts powerful APIs to prevent misuse.'
    };
  }

  return {
    name: 'Permissions-Policy',
    status: 'Present',
    value: pp,
    recommendation: null,
    explanation: 'Permissions-Policy is configured: ' + pp
  };
}

function checkCOEP(headers) {
  const coep = headers['cross-origin-embedder-policy'];
  if (!coep) {
    return {
      name: 'Cross-Origin-Embedder-Policy (COEP)',
      status: 'Missing',
      value: null,
      recommendation: 'Add Cross-Origin-Embedder-Policy: require-corp (requires CORP on cross-origin resources)',
      explanation: 'Prevents loading cross-origin resources that don\'t explicitly grant permission via CORP. Enables powerful features like SharedArrayBuffer.'
    };
  }

  return {
    name: 'Cross-Origin-Embedder-Policy (COEP)',
    status: coep.toLowerCase() === 'require-corp' ? 'Present' : 'Weak',
    value: coep,
    recommendation: coep.toLowerCase() === 'require-corp' ? null : 'Use "require-corp" for full isolation',
    explanation: coep.toLowerCase() === 'require-corp' ? 'COEP require-corp enables cross-origin isolation.' : 'Non-standard value: ' + coep
  };
}

function checkCOOP(headers) {
  const coop = headers['cross-origin-opener-policy'];
  if (!coop) {
    return {
      name: 'Cross-Origin-Opener-Policy (COOP)',
      status: 'Missing',
      value: null,
      recommendation: 'Add Cross-Origin-Opener-Policy: same-origin',
      explanation: 'Isolates your browsing context from cross-origin windows. Enables cross-origin isolation with COEP.'
    };
  }

  return {
    name: 'Cross-Origin-Opener-Policy (COOP)',
    status: ['same-origin', 'same-origin-allow-popups'].includes(coop.toLowerCase()) ? 'Present' : 'Weak',
    value: coop,
    recommendation: ['same-origin', 'same-origin-allow-popups'].includes(coop.toLowerCase()) ? null : 'Use "same-origin" or "same-origin-allow-popups"',
    explanation: 'COOP is set to ' + coop + '. ' + (['same-origin', 'same-origin-allow-popups'].includes(coop.toLowerCase()) ? 'Good isolation.' : 'Consider same-origin for better isolation.')
  };
}

function checkCORP(headers) {
  const corp = headers['cross-origin-resource-policy'];
  if (!corp) {
    return {
      name: 'Cross-Origin-Resource-Policy (CORP)',
      status: 'Missing',
      value: null,
      recommendation: 'Add Cross-Origin-Resource-Policy: same-origin (or cross-origin for public resources)',
      explanation: 'Controls which origins can load your resources. Required for COEP require-corp to work.'
    };
  }

  return {
    name: 'Cross-Origin-Resource-Policy (CORP)',
    status: ['same-origin', 'same-site', 'cross-origin'].includes(corp.toLowerCase()) ? 'Present' : 'Weak',
    value: corp,
    recommendation: ['same-origin', 'same-site', 'cross-origin'].includes(corp.toLowerCase()) ? null : 'Use "same-origin", "same-site", or "cross-origin"',
    explanation: 'CORP is set to ' + corp + '. ' + (['same-origin', 'same-site', 'cross-origin'].includes(corp.toLowerCase()) ? 'Valid policy.' : 'Invalid policy value.')
  };
}

function calculateGrade(analysis) {
  const criticalHeaders = ['Content-Security-Policy', 'Strict-Transport-Security', 'X-Frame-Options', 'X-Content-Type-Options'];
  const importantHeaders = ['Referrer-Policy', 'Permissions-Policy'];
  const advancedHeaders = ['Cross-Origin-Embedder-Policy (COEP)', 'Cross-Origin-Opener-Policy (COOP)', 'Cross-Origin-Resource-Policy (CORP)'];

  let criticalPresent = 0;
  let criticalWeak = 0;
  let importantPresent = 0;
  let importantWeak = 0;
  let advancedPresent = 0;

  analysis.forEach(h => {
    const isCritical = criticalHeaders.includes(h.name);
    const isImportant = importantHeaders.includes(h.name);
    const isAdvanced = advancedHeaders.includes(h.name);

    if (h.status === 'Present') {
      if (isCritical) criticalPresent++;
      else if (isImportant) importantPresent++;
      else if (isAdvanced) advancedPresent++;
    } else if (h.status === 'Weak') {
      if (isCritical) criticalWeak++;
      else if (isImportant) importantWeak++;
    }
  });

  const totalCritical = criticalHeaders.length;
  const totalImportant = importantHeaders.length;
  const totalAdvanced = advancedHeaders.length;

  if (criticalPresent === totalCritical && importantPresent === totalImportant && advancedPresent === totalAdvanced) {
    return { letter: 'A+', description: 'Excellent security posture. All headers properly configured.' };
  }
  if (criticalPresent === totalCritical && importantPresent === totalImportant && criticalWeak === 0 && importantWeak === 0) {
    return { letter: 'A', description: 'Strong security. All critical and important headers present. Advanced headers could be improved.' };
  }
  if (criticalPresent + criticalWeak === totalCritical && criticalWeak <= 1 && importantPresent + importantWeak >= totalImportant - 1) {
    return { letter: 'B', description: 'Good security. Most critical headers present, minor issues with some headers.' };
  }
  if (criticalPresent + criticalWeak >= totalCritical - 1) {
    return { letter: 'C', description: 'Fair security. Several headers missing or misconfigured. Significant room for improvement.' };
  }
  if (criticalPresent + criticalWeak >= totalCritical - 2) {
    return { letter: 'D', description: 'Poor security. Only basic headers present. Major security gaps exist.' };
  }
  return { letter: 'F', description: 'Critical security failure. Essential headers missing. Site vulnerable to common attacks.' };
}
