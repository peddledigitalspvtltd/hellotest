const { isDeepStrictEqual } = require('node:util');
const { normalizeParameterKey } = require('@hellotest/platform/backend/src/utils/stepParameterResolution');
const { normalizeApiRequest } = require('@hellotest/platform/backend/src/utils/testStepAutomation');

const plain = value => String(value || '')
  .replace(/<br\s*\/?>|<\/(?:p|div|li|pre)\s*>/gi, '\n')
  .replace(/<\/?(?:p|div|span|br|strong|b|em|i|code|pre|li|ul|ol)\s*\/?>/gi, ' ')
  .replace(/&(?:nbsp|lt|gt|quot|apos|amp);|&#(?:39|34|x27|x22);/gi, entity => ({
    '&nbsp;':' ', '&lt;':'<', '&gt;':'>', '&quot;':'"', '&apos;':"'", '&amp;':'&',
    '&#39;':"'", '&#34;':'"', '&#x27;':"'", '&#x22;':'"'
  })[entity.toLowerCase()]).trim();
const method = 'GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS';
const actionTarget = new RegExp(`^\\s*(?:(?:Given|When|Then|And|But)\\s+)?(?:(?:I|we|the client)\\s+)?(?:(?:send|call|execute|perform|issue|make|invoke)\\s+(?:(?:an?|the)\\s+)?)?(?:HTTP\\s+)?(${method})\\s+(?:(?:HTTP|API)\\s+)?(?:request\\s+)?(?:to\\s+)?(?:\x60([^\x60\\r\\n]+)\x60|((?:https?://|/|@[tsr]\\.|\\{\\{)[^\\s,;<>]+))`, 'i');
const actionBoundary = new RegExp(`\\s*;\\s*|\\n+|,?\\s+(?:(?:and\\s+)?then|and(?=\\s+(?:(?:I|we)\\s+)?(?:${method})\\b))\\s+`, 'iy');
const reference = '@[tsr]\\.(?:[A-Za-z][A-Za-z0-9_-]*|\\[(?:\\\\.|[^\\]\\\\\\r\\n])+\\])';
const statusSubject = /^(?:the\s+)?(?:(?:API|server|endpoint)\s+)?(?:HTTP(?:\s+(?:response\s+)?(?:status(?:\s+code)?|code))?|(?:response\s+)?status(?:\s+code)?|response\s+code|(?:(?:does|must|should)\s+not\s+)?returns?|responds?\s+with)\b\s*/i;
const statusReason='OK|Created|Accepted|No Content|Bad Request|Unauthorized|Forbidden|Not Found|Conflict|Unprocessable (?:Entity|Content)|Too Many Requests';
const statusValue = new RegExp(`^([1-5]\\d\\d\\b|${reference})(?:\\s+(?:${statusReason}))?[.!]?$`,'i');
const jsonComparison = /^(?:(?:and\s+)?(?:the\s+)?(?:response\s+)?JSON(?:Path)?\s+(?:field\s+)?)?`?(\$(?:\.[A-Za-z_][\w-]*|\[\d+\])+|[A-Za-z_][\w-]*)`?\s+(does not equal|is not|is at least|is at most|is less than|is greater than|(?:must|should)\s+equal|(?:must|should)\s+exist|(?:is|must be|should be)\s+present|equals?|is|contains|exists|[<>]=?|[=!]=|=)(?:\s+(.+))?$/i;
const captureIntent = /\b(?:capture|extract|store|save)\s+`?(\$(?:\.[A-Za-z_][\w-]*|\[\d+\])+|\$)`?\s+(?:as|into|in|to)\s+`?(@[tsr]\.(?:[A-Za-z][A-Za-z0-9_-]*|\[(?:\\.|[^\]\\\r\n])+\]))`?/ig;
const namedCaptureIntent = /\b(?:capture|extract|store|save)\s+(?:the\s+)?response\s+(field|header)\s+`?([A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)*)`?\s+(?:as|into|in|to)\s+`?(@[tsr]\.(?:[A-Za-z][A-Za-z0-9_-]*|\[(?:\\.|[^\]\\\r\n])+\]))`?/ig;
const captureOutput = new RegExp(`\\b(?:capture|extract|store|save)\\s+\x60?(${reference})\x60?`,'ig');

function apiInputProse(value) {
  return plain(value).replace(captureIntent,' ').replace(namedCaptureIntent,' ').replace(captureOutput,' ');
}

function splitQuotedClauses(outcome,boundary) {
  const clauses=[];
  let start=0, quote=null, depth=0;
  for (let index=0;index<outcome.length;index++) {
    const character=outcome[index];
    if (quote) {
      if (character==='\\') index++;
      else if (character===quote) quote=null;
      continue;
    }
    if (character==='"' || character==='`' || character==="'" && (index===0 || /[\s=(:,\[]/.test(outcome[index-1]))) { quote=character;continue; }
    if (character==='[' || character==='{') depth++;
    else if (character===']' || character==='}') depth=Math.max(0,depth-1);
    if (depth) continue;
    boundary.lastIndex=index;
    const delimiter=boundary.exec(outcome);
    if (!delimiter) continue;
    clauses.push(outcome.slice(start,index).trim());
    start=index+delimiter[0].length;
    index=start-1;
  }
  return [...clauses,outcome.slice(start).trim()].filter(Boolean);
}

const outcomeBoundary=/(?:[;\n]|[.]\s+(?=[A-Za-z$`])|\s+and\s+|,\s+(?=(?:the\s+)?(?:response\s+)?(?:HTTP\b|status\b|JSON(?:Path)?\b|headers?\s+|body\s+|time\s+)))/iy;
const outcomeClauses=outcome=>splitQuotedClauses(outcome,outcomeBoundary);

const outcomeCommand = clause => clause.trim().replace(/^(?:assert|verify|confirm|check|expect)\s+(?:that\s+)?/i,'');

function statusClause(input) {
  const clause=outcomeCommand(input);
  const subject=statusSubject.exec(clause);
  const value=subject ? clause.slice(subject[0].length).replace(/^(?:(?:is|equals|must be|should be)\s+|[:=]\s*)/i,'').replace(/^an?\s+/i,'').replace(/^HTTP\s+/i,'') : clause;
  const alternatives=/^[1-5]\d\d\s*(?:(?:[/–-]|\bor\b|\bto\b)\s*(?:HTTP\s+)?[1-5]\d\d\b|\(\s*(?:or\s+)?[1-5]\d\d\b)/i;
  if (alternatives.test(value) || subject && (/\bnot\b/i.test(subject[0]) || /^(?:(?:is\s+)?(?:not|non-)\b|!=|[<>]=?|[1-5]xx\b)/i.test(value))) return { unsupported:true };
  const expected=statusValue.exec(value)?.[1];
  return expected ? { expected } : null;
}

const compactJsonComparison = new RegExp(`^\\s*(\\$(?:\\.[A-Za-z_][\\w-]*|\\[\\d+\\])+|[A-Za-z_][\\w-]*)\\s*(?:==?\\s*|\\s+)("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|${reference}|true|false|null|-?\\d+(?:\\.\\d+)?)\\s*(,|$)`, 'i');

function compactJsonIntent(clause) {
  const prefix=/^(?:and\s+)?(?:the\s+)?(?:response\s+)?JSON(?:Path)?\s+(?:field\s+)?/i.exec(clause);
  if (!prefix) return [];
  const rows=[];
  let remaining=clause.slice(prefix[0].length).trim().replace(/\.$/,'');
  while (remaining) {
    const match=compactJsonComparison.exec(remaining);
    if (!match || match[3]===',' && !remaining.slice(match[0].length).trim()) return [];
    const [,path,expected]=match;
    rows.push({kind:'json_path',target:path.startsWith('$')?path:`$.${path}`,operator:'eq',expected});
    remaining=remaining.slice(match[0].length).trim();
  }
  return rows;
}

function jsonIntent(clauses) {
  return clauses.flatMap(part => {
    const clause = outcomeCommand(part);
    if (!/^(?:and\s+)?(?:(?:the\s+)?(?:response\s+)?JSON(?:Path)?\s+|`?\$\.)/i.test(clause)) return [];
    const compact=compactJsonIntent(clause);
    if (compact.length) return compact;
    const comparison = jsonComparison.exec(clause.trim());
    if (!comparison) return [];
    const [, path, expression, rawValue] = comparison;
    const operator = ({ equal:'eq', equals:'eq', is:'eq', 'must equal':'eq', 'should equal':'eq', '=':'eq', '==':'eq', contains:'contains',
      exists:'exists', 'must exist':'exists', 'should exist':'exists', 'is present':'exists', 'must be present':'exists', 'should be present':'exists',
      'does not equal':'ne', 'is not':'ne', '!=':'ne', '<':'lt', '<=':'lte', '>':'gt', '>=':'gte',
      'is less than':'lt', 'is at most':'lte', 'is greater than':'gt', 'is at least':'gte' })[expression.toLowerCase().replace(/\s+/g,' ')];
    const expected = rawValue?.trim().replace(/\.$/, '') || null;
    if (operator === 'exists' ? expected : !expected || /\s+or\s+/i.test(expected)) return [];
    return [{ kind:'json_path', target:path.startsWith('$') ? path : `$.${path}`, operator, ...(expected ? { expected } : {}) }];
  });
}

function responseIntent(clauses) {
  return clauses.flatMap(part => {
    const clause = outcomeCommand(part).replace(/[.]$/,'');
    const header = /^(?:the\s+)?(?:response\s+)?header\s+`?([a-z][\w-]*)`?\s+(exists|is present|does not equal|is not|equals?|is|contains)(?:\s+(.+))?$/i.exec(clause);
    if (header) {
      const [, name, comparison, expected] = header;
      const target = name.toLowerCase();
      const operator = {'exists':'exists','is present':'exists','does not equal':'ne','is not':'ne','contains':'contains'}[comparison.toLowerCase()] || 'eq';
      if (operator === 'exists' && !expected) return [{kind:'header_present', target}];
      if (expected) return [{kind:'header', target, operator, expected}];
    }
    const body = /^(?:the\s+)?response\s+body\s+(contains|does not contain|excludes)\s+(.+)$/i.exec(clause);
    if (body) return [{kind:body[1].toLowerCase()==='contains'?'body_contains':'body_not_contains',expected:body[2]}];
    const duration = /^(?:the\s+)?response\s+(?:time|duration)\s+(?:is\s+)?(?:at most|no more than|within|<=)\s+(\d+(?:\.\d+)?)\s*(milliseconds?|ms|seconds?|s)$/i.exec(clause);
    return duration && Number(duration[1]) > 0 ? [{kind:'response_time',operator:'lte',expected:String(Number(duration[1])*(/^s/i.test(duration[2])?1000:1))}] : [];
  });
}

function jsonBody(action) {
  const source = /\b(?:with|using|send(?:ing)?)\s+(?:the\s+)?JSON\s+(?:request\s+)?(?:body|payload)\s*(?::|=)?\s*(?:`([^`]+)`|([\[{][\s\S]*[\]}]))\s*[.]?$/i.exec(action);
  if (!source) return undefined;
  try { return JSON.parse(source[1] || source[2]); } catch { return undefined; }
}

function authoredApiIntent(step) {
  const action = plain(step.action);
  const actions = splitQuotedClauses(action,actionBoundary);
  const requests = actions.flatMap(clause => {
    const match = actionTarget.exec(clause.replace(/^\s*(?:[-*•]|\d+[.)])\s+/,''));
    if (!match) return [];
    const url = match[2] || match[3].replace(/[).!]+$/, '');
    return /^(?:https?:\/\/|\/(?!\/)|@[tsr]\.|\{\{)/i.test(url) ? [{ method:match[1].toUpperCase(), url }] : [];
  });
  const outcome = plain(step.expected_result);
  const clauses=outcomeClauses(outcome);
  const statuses=clauses.map(statusClause).filter(Boolean);
  const exactStatuses=[...new Set(statuses.map(item=>item.expected).filter(Boolean))];
  const nonExactStatus=statuses.some(item=>item.unsupported) || exactStatuses.length>1;
  const source = `${action}; ${outcome}`;
  const captures = [...source.matchAll(captureIntent)].map(([, path, parameter]) => ({ path, parameter }));
  for (const [, kind, name, parameter] of source.matchAll(namedCaptureIntent)) {
    const header = kind.toLowerCase() === 'header';
    const path = header ? `header:${name.toLowerCase()}` : `$.${name}`;
    if (!captures.some(item => item.path === path && item.parameter === parameter)) captures.push({ path, parameter });
  }
  const body=jsonBody(action);
  return { requests, assertions:[...(!nonExactStatus && exactStatuses.length ? [{kind:'status',expected:exactStatuses[0]}] : []), ...jsonIntent(clauses), ...responseIntent(clauses)], captures,
    ...(nonExactStatus ? { non_exact_status:true } : {}),
    ...(body !== undefined ? { body:{mode:'json',value:body} } : {}) };
}

function parsedEndpoint(value) {
  if (!/^(?:https?:\/\/|\/(?!\/))/i.test(value)) return null;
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
    const explicitQuery = new URLSearchParams(queryStart < 0 ? '' : authored.slice(queryStart+1));
    return (generated.query_params || []).every(row => !explicitQuery.has(row.key) && configuredKeys.has(row.key));
  }
  if (expected.pathname !== candidate.pathname) return false;
  if (/^https?:\/\//i.test(authored) && expected.origin !== candidate.origin) return false;
  const query = new URLSearchParams(candidate.search);
  for (const {key,value} of generated.query_params || []) query.append(key, value);
  const authoredKeys = [...new Set(expected.searchParams.keys())];
  return authoredKeys.every(key => isDeepStrictEqual(expected.searchParams.getAll(key),query.getAll(key))) &&
    [...query.keys()].every(key => authoredKeys.includes(key) || configuredKeys.has(key));
}

function parseExpected(value, fromAuthor = false) {
  const text = String(value ?? '').trim();
  if (fromAuthor && /^`[^`]+`$|^'[^']+'$/.test(text)) return text.slice(1, -1);
  try { return JSON.parse(text); } catch { return text; }
}

function assertAuthoredApiIntent(step, request) {
  const { requests, assertions, captures, body, non_exact_status } = authoredApiIntent(step);
  const fail = message => { throw Object.assign(new Error(`Step ${step.step_order || 1}: ${message}`), {
    code:'AUTOMATION_API_INTENT_MISMATCH', statusCode:422
  }); };
  if (requests.length > 1) fail('This section contains multiple explicit HTTP requests. Split them into ordered API sections to preserve every request and its checks.');
  if (non_exact_status) fail('The authored response allows alternative, ranged, or negated HTTP statuses. This runner needs an exact expected status for each scenario.');
  const authored = requests[0];
  const configured = normalizeApiRequest(step.api_request);
  if (authored && (authored.method !== request.method || !matchesEndpoint(authored.url,request,configured))) {
    fail('Preserve the HTTP method and exact documented endpoint from the authored action, including its explicit query values.');
  }
  if (body && (request.body_mode !== body.mode || !isDeepStrictEqual(parseExpected(request.body),body.value))) {
    fail('Preserve the exact authored JSON request body, including its values and scoped input references.');
  }
  for (const assertion of assertions) {
    const header = assertion.kind.startsWith('header');
    const matching = request.validations.filter(candidate => (candidate.kind === assertion.kind || assertion.kind === 'header_present' && candidate.kind === 'header' && candidate.operator === 'exists')
      && (!assertion.target || (header ? candidate.target?.toLowerCase() : candidate.target) === assertion.target));
    if (assertion.kind === 'status') {
      if (!matching.length || matching.some(candidate => candidate.expected !== assertion.expected)) fail(`Preserve the authored HTTP ${assertion.expected} response assertion.`);
    } else if (assertion.kind === 'header_present') {
      if (!matching.length) fail(`Preserve the authored presence check for response header ${assertion.target}.`);
    } else {
      const equal = candidate => assertion.kind==='json_path' || assertion.kind==='response_time'
        ? isDeepStrictEqual(parseExpected(assertion.expected,true),parseExpected(candidate.expected))
        : String(parseExpected(assertion.expected,true)) === candidate.expected;
      const defaultOperator = assertion.kind==='response_time' ? 'lte' : 'eq';
      if (!matching.some(candidate => (!assertion.operator || (candidate.operator || defaultOperator) === assertion.operator) && (assertion.operator === 'exists' || equal(candidate)))) {
        fail(assertion.kind === 'json_path' ? `Preserve the authored JSONPath ${assertion.operator} check for ${assertion.target}.`
          : `Preserve the authored ${assertion.kind.split('_').join(' ')} check${assertion.target ? ` for ${assertion.target}` : ''}.`);
      }
      if (assertion.operator === 'eq' && matching.some(candidate =>
        (candidate.operator || 'eq') === 'eq' && !equal(candidate) || candidate.operator === 'ne' && equal(candidate))) {
        fail(`Remove the contradictory ${assertion.kind === 'json_path' ? 'JSONPath' : 'header'} check for ${assertion.target}.`);
      }
    }
  }
  for (const capture of captures) {
    if (!request.captures.some(candidate => candidate.path === capture.path && normalizeParameterKey(candidate.parameter, 'r') === normalizeParameterKey(capture.parameter, 'r'))) {
      fail(`Preserve the authored response capture from ${capture.path} to ${capture.parameter}.`);
    }
  }
}

function documentedApiRequests(context, network = []) {
  const responseContracts=(explicitApiFlow(context) || []).flatMap(step=>{
    const intent=authoredApiIntent(step);
    return intent.requests.map(endpoint=>({...endpoint,validations:intent.assertions,captures:intent.captures}));
  });
  const authored = splitQuotedClauses(plain(context),actionBoundary).flatMap(action=>{
    const intent=authoredApiIntent({action});
    return intent.requests.map(endpoint=>({...endpoint,...(intent.body ? {body:JSON.stringify(intent.body.value)} : {})}));
  });
  return [...authored,...responseContracts,...network.filter(row=>row && row.method && row.url).map(row=>({method:String(row.method).toUpperCase(),url:row.url,body:row.request_body}))];
}

function explicitApiFlow(brief) {
  const rows=[];
  for (const sentence of splitQuotedClauses(plain(brief),actionBoundary)) {
    const clause=sentence.trim().replace(/^\s*(?:[-*•]|\d+[.)])\s+/,'');
    if (!clause) continue;
    const [action, ...result] = clause.split(/\s+=>\s+|\s+(?=expect(?:ed)?\s+(?:HTTP\b|JSON\b|response\b|status\b))/i);
    const expected_result=result.join(' ').replace(/^expect(?:ed)?\s+/i,'');
    const request=authoredApiIntent({action}).requests;
    if (request.length===1) {
      rows.push({step_type:'api',action,expected_result});
      continue;
    }
    const intent=authoredApiIntent({expected_result:clause});
    if (!rows.length || (!intent.assertions.length && !intent.captures.length)) return null;
    const previous=rows.at(-1);
    previous.expected_result=[previous.expected_result,clause].filter(Boolean).join('; ');
  }
  if (!rows.length || rows.length>40 || rows.some(row=>!authoredApiIntent(row).assertions.length)) return null;
  return rows;
}

function assertApiEndpointEvidence(step, request, documented, hasRuntimeBase) {
  const configured = normalizeApiRequest(step.api_request);
  const authored = authoredApiIntent(step).requests;
  const fail = message => { throw Object.assign(new Error(`Step ${step.step_order || 1}: ${message}`),{
    code:'AUTOMATION_UNGROUNDED_API_TARGET',statusCode:422
  }); };
  if (!configured?.url && !authored.length && !documented.some(endpoint=>endpoint.method===request.method && matchesEndpoint(endpoint.url,request,configured))) {
    fail('The HTTP operation has no documented method and endpoint. Use the matching request from the supplied API contract or provide the exact operation or authorized fixture. A plausible route on a known host is insufficient.');
  }
  if (request.url.startsWith('/') && !hasRuntimeBase) {
    fail('The relative API endpoint has no configured base URL. Select its Test Environment, bind the scoped API base URL, or use the documented absolute endpoint.');
  }
  if (/^\/\//.test(request.url) || !/^(?:https?:\/\/|\/(?!\/)|@[tsr]\.|\{\{)/i.test(request.url)) {
    fail('Use an HTTP endpoint, a rooted path with an authorized base URL, or the exact configured URL parameter.');
  }
}

function assertApiBodyEvidence(step, request, documented) {
  if (!request.body || normalizeApiRequest(step.api_request)?.body || authoredApiIntent(step).body) return;
  const matching = documented.filter(endpoint=>endpoint.body && endpoint.method===request.method && matchesEndpoint(endpoint.url,request));
  const authored=plain(step.action);
  const includesLiteral = value => {
    const text=String(value);
    if (!text) return /(?:""|'')/.test(authored);
    const escape=text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    return new RegExp(`(?:^|[^\\w-])${escape}(?:$|[^\\w-])`).test(authored);
  };
  const grounded = value => {
    if (Array.isArray(value)) return value.length ? value.every(grounded) : includesLiteral('[]');
    if (value && typeof value==='object') {
      const fields=Object.entries(value);
      return fields.length ? fields.every(([key,item])=>includesLiteral(key) && grounded(item)) : includesLiteral('{}');
    }
    return includesLiteral(value);
  };
  const payload = request.body_mode==='json' ? parseExpected(request.body) : request.body;
  if (matching.some(endpoint=>isDeepStrictEqual(parseExpected(endpoint.body),payload)) || grounded(payload)) return;
  throw Object.assign(new Error(`Step ${step.step_order || 1}: Preserve the documented request payload or the explicit authored field names and scoped input values. Do not invent extra body fields or fixture values.`),{
    code:'AUTOMATION_API_INTENT_MISMATCH',statusCode:422
  });
}

const genericSuccess=/^(?:(?:the\s+)?(?:API|request|response|operation|service)\s+)?(?:(?:is|should be|must be|returns?|responds?|completes?|succeeds?)\s+)?(?:successful(?:ly)?|success|OK|accepted|completed|succeeds?)\.?$/i;
const documentedResponse=/^(?:the\s+)?(?:response\s+)?(?:matches?\s+(?:the\s+)?(?:reviewed|documented|imported)\s+(?:response\s+)?contract|(?:reviewed|documented|imported)\s+response\s+contract)\.?$/i;

function matchingResponseDocs(step, documented) {
  const configured=normalizeApiRequest(step.api_request);
  const endpoint=configured?.url ? configured : authoredApiIntent(step).requests[0];
  if (!endpoint) return new Set(documented.map(item=>`${item.method} ${item.url}`)).size===1 ? documented : [];
  return documented.filter(item=>item.method===endpoint.method && matchesEndpoint(item.url,endpoint,configured));
}

function reviewedResponseDescription(clause, checks) {
  if (documentedResponse.test(clause)) return checks.length>0;
  if (/^(?:the\s+)?documented response JSON Schema\.?$/i.test(clause)) return checks.some(check=>check.kind==='json_schema');
  if (/^(?:the\s+)?imported response body contains check\.?$/i.test(clause)) return checks.some(check=>check.kind==='body_contains');
  if (/^(?:the\s+)?imported response body exclusion check\.?$/i.test(clause)) return checks.some(check=>check.kind==='body_not_contains');
  const description=/^(?:response\s+)?(JSONPath|header)\s+(.+?)\s+using the imported comparison\.?$/i.exec(clause);
  return Boolean(description && checks.some(check=>description[1].toLowerCase()==='header'
    ? check.kind==='header' && description[2].toLowerCase()===check.target?.toLowerCase()
    : check.kind==='json_path' && description[2]===check.target));
}

function apiResponseEvidenceGap(step, documented) {
  const { assertions, captures, non_exact_status }=authoredApiIntent(step);
  if (non_exact_status) return { reason:'The authored response makes a non-exact or conflicting HTTP status assertion.',
    required_context:['Specify the exact expected HTTP status for this scenario or provide the distinct response cases.'] };
  const configured=normalizeApiRequest(step.api_request);
  const docs=matchingResponseDocs(step,documented);
  const reviewed=[...(configured?.validations || []),...docs.flatMap(item=>item.validations || [])];
  const known=[...assertions,...reviewed];
  const configuredOutputs=new Set([...(configured?.captures || []),...captures,...docs.flatMap(item=>item.captures || [])].map(item=>normalizeParameterKey(item.parameter,'r')));
  const bareOutputs=[...plain(`${step.action || ''}; ${step.expected_result || ''}`).matchAll(captureOutput)];
  if (bareOutputs.some(([,parameter])=>!configuredOutputs.has(normalizeParameterKey(parameter,'r')))) {
    return { reason:'The authored response capture names an output without identifying its source field.',
      required_context:['Specify the response JSONPath or header to capture into the scoped output.'] };
  }
  for (const part of outcomeClauses(plain(step.expected_result))) {
    const clause=outcomeCommand(part);
    if (!apiInputProse(clause).replace(/[.!]+$/,'').trim()) continue;
    if ((genericSuccess.test(clause) || documentedResponse.test(clause))
      && new Set(known.filter(check=>check.kind==='status').map(check=>check.expected)).size>1) {
      return { reason:'The available response contracts describe different HTTP outcomes for this request.',
        required_context:['Specify the exact expected HTTP status for this scenario.'] };
    }
    if (statusClause(clause)?.expected || jsonIntent([clause]).length || responseIntent([clause]).length || reviewedResponseDescription(clause,reviewed)) continue;
    if (genericSuccess.test(clause) && known.some(check=>check.kind==='status' && /^2\d\d$/.test(check.expected))) continue;
    return { reason:'The authored API outcome has no grounded executable response check for every requirement.',
      required_context:['Specify the status, response field and value, header, body text, or schema that proves the expected behavior. You can also import a reviewed API response contract.'] };
  }
  return null;
}

function equivalentResponseCheck(reference, candidate) {
  const headerPresent = check => check.kind==='header_present' || check.kind==='header' && check.operator==='exists';
  if (headerPresent(reference) && headerPresent(candidate)) return reference.target?.toLowerCase()===candidate.target?.toLowerCase();
  if (reference.kind!==candidate.kind) return false;
  const header=reference.kind==='header';
  if ((header ? reference.target?.toLowerCase() : reference.target || '')!==(header ? candidate.target?.toLowerCase() : candidate.target || '')) return false;
  const fallback=reference.kind==='response_time'?'lte':'eq';
  if ((reference.operator || fallback)!==(candidate.operator || fallback)) return false;
  if (reference.operator==='exists') return true;
  if (reference.kind==='json_path' || reference.kind==='json_schema' || reference.kind==='response_time') {
    return isDeepStrictEqual(parseExpected(reference.expected,true),parseExpected(candidate.expected));
  }
  return String(parseExpected(reference.expected,true))===String(candidate.expected);
}

function assertApiResponseEvidence(step, request, documented) {
  const authored=authoredApiIntent(step);
  const existing=normalizeApiRequest(step.api_request);
  const documents=matchingResponseDocs(step,documented);
  const reviewed=[...(existing?.validations || []),...documents.flatMap(item=>item.validations || [])];
  const known=[...authored.assertions,...reviewed];
  const fail=message=>{ throw Object.assign(new Error(`Step ${step.step_order || 1}: ${message}`),{code:'AUTOMATION_API_RESPONSE_UNGROUNDED',statusCode:422}); };
  if (request.validations.some(check=>!known.some(reference=>equivalentResponseCheck(reference,check)))) {
    fail('Use only response assertions from the authored outcome or an endpoint-matched reviewed API contract. Remove unrelated or invented checks.');
  }
  const knownCaptures=[...authored.captures,...(existing?.captures || []),...documents.flatMap(item=>item.captures || [])];
  if (request.captures.some(capture=>!knownCaptures.some(reference=>reference.path===capture.path
    && normalizeParameterKey(reference.parameter,'r')===normalizeParameterKey(capture.parameter,'r')))) {
    fail('Use only authored or reviewed response capture paths and output parameters. Remove inferred outputs that are missing a source contract.');
  }
  const captureNames=[...plain(`${step.action || ''}; ${step.expected_result || ''}`).matchAll(captureOutput)]
    .map(([,parameter])=>normalizeParameterKey(parameter,'r'));
  if (captureNames.some(name=>!request.captures.some(capture=>normalizeParameterKey(capture.parameter,'r')===name))) {
    fail('Keep the reviewed source path for every response output explicitly named by the authored case.');
  }
  const clauses=outcomeClauses(plain(step.expected_result)).map(outcomeCommand);
  if (clauses.some(clause=>genericSuccess.test(clause)) && !request.validations.some(check=>check.kind==='status' && /^2\d\d$/.test(check.expected))) {
    fail('Keep the documented successful HTTP status as an executable assertion.');
  }
  if (clauses.some(clause=>documentedResponse.test(clause)) && reviewed.some(check=>!request.validations.some(candidate=>equivalentResponseCheck(check,candidate)))) {
    fail('Keep all reviewed response assertions for the documented contract.');
  }
}

module.exports = { authoredApiIntent, apiInputProse, assertAuthoredApiIntent, matchesEndpoint, documentedApiRequests, explicitApiFlow, assertApiEndpointEvidence, assertApiBodyEvidence, apiResponseEvidenceGap, assertApiResponseEvidence };
