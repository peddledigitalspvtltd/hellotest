const { isDeepStrictEqual } = require('node:util');
const { normalizeParameterKey } = require('@hellotest/platform/backend/src/utils/stepParameterResolution');
const { normalizeApiRequest } = require('@hellotest/platform/backend/src/utils/testStepAutomation');

const plain = value => String(value || '')
  .replace(/<\/?(?:p|div|span|br|strong|b|em|i|code|pre|li|ul|ol)\s*\/?>/gi, ' ')
  .replace(/&(?:nbsp|lt|gt|quot|apos|amp);|&#(?:39|34|x27|x22);/gi, entity => ({
    '&nbsp;':' ', '&lt;':'<', '&gt;':'>', '&quot;':'"', '&apos;':"'", '&amp;':'&',
    '&#39;':"'", '&#34;':'"', '&#x27;':"'", '&#x22;':'"'
  })[entity.toLowerCase()]).trim();
const method = 'GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS';
const actionTarget = new RegExp(`^\\s*(?:(?:Given|When|Then|And|But)\\s+)?(?:(?:I|we|the client)\\s+)?(?:(?:send|call|execute|perform|issue|make|invoke)\\s+(?:(?:an?|the)\\s+)?)?(?:HTTP\\s+)?(${method})\\s+(?:(?:HTTP|API)\\s+)?(?:request\\s+)?(?:to\\s+)?(?:\x60([^\x60\\r\\n]+)\x60|((?:https?://|/|@[tsr]\\.|\\{\\{)[^\\s,;<>]+))`, 'i');
const explicitStatus = /\b(?:HTTP(?:\s+(?:response\s+)?status(?:\s+code)?)?|(?:response\s+)?status(?:\s+code)?|returns?)\s*(?:(?:is|equals)\s+|[:=]\s*)?([1-5]\d\d)\b/ig;
const jsonComparison = /^(?:(?:and\s+)?(?:the\s+)?(?:response\s+)?JSON(?:Path)?\s+)?`?(\$(?:\.[A-Za-z_][\w-]*|\[\d+\])+|[A-Za-z_][\w-]*)`?\s+(equals?|is|matches|contains|exists|does not equal|is not)(?:\s+(.+))?$/i;
const captureIntent = /\b(?:capture|extract|store|save)\s+`?(\$(?:\.[A-Za-z_][\w-]*|\[\d+\])+|\$)`?\s+(?:as|into|in|to)\s+`?(@[tsr]\.(?:[A-Za-z][A-Za-z0-9_-]*|\[(?:\\.|[^\]\\\r\n])+\]))/ig;
const namedCaptureIntent = /\b(?:capture|extract|store|save)\s+(?:the\s+)?response\s+(field|header)\s+`?([A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)*)`?\s+(?:as|into|in|to)\s+`?(@[tsr]\.(?:[A-Za-z][A-Za-z0-9_-]*|\[(?:\\.|[^\]\\\r\n])+\]))/ig;

function statusIntent(outcome) {
  const matches = [...outcome.matchAll(explicitStatus)];
  const values = new Set(matches.map(match => match[1]));
  if (values.size !== 1 || matches.some(match => /^\s*(?:[/–-]|\bor\b|\bto\b)\s*(?:HTTP\s+)?[1-5]\d\d\b/i.test(outcome.slice(match.index + match[0].length)))) return null;
  return values.values().next().value;
}

function jsonIntent(outcome) {
  return outcome.split(/\s*;\s*|\s+and\s+(?=(?:the\s+)?(?:response\s+)?JSON(?:Path)?\s+|`?\$\.)/i).flatMap(clause => {
    if (!/^(?:and\s+)?(?:(?:the\s+)?(?:response\s+)?JSON(?:Path)?\s+|`?\$\.)/i.test(clause)) return [];
    const comparison = jsonComparison.exec(clause.trim());
    if (!comparison) return [];
    const [, path, expression, rawValue] = comparison;
    const operator = ({ equal:'eq', equals:'eq', is:'eq', matches:'matches', contains:'contains', exists:'exists', 'does not equal':'ne', 'is not':'ne' })[expression.toLowerCase()];
    const expected = rawValue?.trim().replace(/\.$/, '') || null;
    if (operator === 'exists' ? expected : !expected || /\s+or\s+/i.test(expected)) return [];
    return [{ kind:'json_path', target:path.startsWith('$') ? path : `$.${path}`, operator, ...(expected ? { expected } : {}) }];
  });
}

function authoredApiIntent(step) {
  const actions = plain(step.action).split(/\s*;\s*|\n+|\s+(?:and then|then)\s+/i);
  const requests = actions.flatMap(action => {
    const match = actionTarget.exec(action);
    if (!match) return [];
    const url = match[2] || match[3].replace(/[).!?]+$/, '');
    return /^(?:https?:\/\/|\/(?!\/)|@[tsr]\.|\{\{)/i.test(url) ? [{ method:match[1].toUpperCase(), url }] : [];
  });
  const outcome = plain(step.expected_result);
  const status = statusIntent(outcome);
  const source = `${plain(step.action)}; ${outcome}`;
  const captures = [...source.matchAll(captureIntent)].map(([, path, parameter]) => ({ path, parameter }));
  for (const [, kind, name, parameter] of source.matchAll(namedCaptureIntent)) {
    const header = kind.toLowerCase() === 'header';
    const path = header ? `header:${name.toLowerCase()}` : `$.${name}`;
    if (!captures.some(item => item.path === path && item.parameter === parameter)) captures.push({ path, parameter });
  }
  return { requests, assertions:[...(status ? [{kind:'status',expected:status}] : []), ...jsonIntent(outcome)], captures };
}

function parsedEndpoint(value) {
  if (/@[tsr]\.|\{\{|\$\{/i.test(value)) return null;
  try {
    const url = new URL(value, 'https://authoring.invalid');
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    return url;
  } catch { return null; }
}

function matchesEndpoint(authored, generated, configured) {
  const expected = parsedEndpoint(authored), candidate = parsedEndpoint(generated.url);
  const configuredKeys = new Set((configured?.query_params || []).map(row => row.key));
  if (!expected || !candidate) {
    if (authored !== generated.url) return false;
    const queryStart = authored.indexOf('?');
    if (queryStart < 0) return true;
    const explicitQuery = new URLSearchParams(authored.slice(queryStart+1));
    return (generated.query_params || []).every(row => !explicitQuery.has(row.key) && configuredKeys.has(row.key));
  }
  if (expected.pathname !== candidate.pathname) return false;
  if (/^https?:\/\//i.test(authored) && expected.origin !== candidate.origin) return false;
  const query = new URLSearchParams(candidate.search);
  for (const {key,value} of generated.query_params || []) query.append(key, value);
  const authoredKeys = [...new Set(expected.searchParams.keys())];
  return authoredKeys.every(key => isDeepStrictEqual(expected.searchParams.getAll(key),query.getAll(key))) &&
    (!authoredKeys.length || [...query.keys()].every(key => authoredKeys.includes(key) || configuredKeys.has(key)));
}

function parseExpected(value, fromAuthor = false) {
  const text = String(value ?? '').trim();
  if (fromAuthor && /^`[^`]+`$|^'[^']+'$/.test(text)) return text.slice(1, -1);
  try { return JSON.parse(text); } catch { return text; }
}

function assertAuthoredApiIntent(step, request) {
  const { requests, assertions, captures } = authoredApiIntent(step);
  const fail = message => { throw Object.assign(new Error(`Step ${step.step_order || 1}: ${message}`), {
    code:'AUTOMATION_API_INTENT_MISMATCH', statusCode:422
  }); };
  if (requests.length > 1) fail('This section contains multiple explicit HTTP requests. Split them into ordered API sections to preserve every request and its checks.');
  const authored = requests[0];
  const configured = normalizeApiRequest(step.api_request);
  if (authored && (authored.method !== request.method || !matchesEndpoint(authored.url,request,configured))) {
    fail('Preserve the HTTP method and exact documented endpoint from the authored action, including its explicit query values.');
  }
  for (const assertion of assertions) {
    const matching = request.validations.filter(candidate => candidate.kind === assertion.kind && (!assertion.target || candidate.target === assertion.target));
    if (assertion.kind === 'status') {
      if (!matching.length || matching.some(candidate => candidate.expected !== assertion.expected)) fail(`Preserve the authored HTTP ${assertion.expected} response assertion.`);
    } else {
      const equal = candidate => isDeepStrictEqual(parseExpected(assertion.expected,true),parseExpected(candidate.expected));
      if (!matching.some(candidate => (candidate.operator || 'eq') === assertion.operator && (assertion.operator === 'exists' || equal(candidate)))) {
        fail(`Preserve the authored JSONPath ${assertion.operator} check for ${assertion.target}.`);
      }
      if (assertion.operator === 'eq' && matching.some(candidate =>
        (candidate.operator || 'eq') === 'eq' && !equal(candidate) || candidate.operator === 'ne' && equal(candidate))) {
        fail(`Remove the contradictory JSONPath check for ${assertion.target}.`);
      }
    }
  }
  for (const capture of captures) {
    if (!request.captures.some(candidate => candidate.path === capture.path && normalizeParameterKey(candidate.parameter, 'r') === normalizeParameterKey(capture.parameter, 'r'))) {
      fail(`Preserve the authored response capture from ${capture.path} to ${capture.parameter}.`);
    }
  }
}

module.exports = { authoredApiIntent, assertAuthoredApiIntent };
