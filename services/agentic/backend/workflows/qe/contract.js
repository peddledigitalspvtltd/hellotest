'use strict';
/**
 * API contract comprehension (legacy QE stage 3).
 *
 * The legacy stage read a hand-written contract file first, let it override anything found in source, and flagged every
 * source-only value as an assumption. Here the same discipline is applied to the evidence HelloTest actually has:
 *
 *   - reviewed API sources attached to the Story (OpenAPI, Postman, HAR, cURL), already reduced to operation shapes;
 *   - repository route evidence from the API Test Case agent (method, path, required parameters, expected status).
 *
 * No model is involved. Evidence is merged per operation, ranked (specification > observed traffic > documented example >
 * repository source), and anything the evidence does not settle becomes an explicit ambiguity instead of a guess.
 */
const RANK = Object.freeze({ CONFIRMED_FROM_SPEC: 4, OBSERVED_TRAFFIC: 3, DOCUMENTED_EXAMPLE: 2, SOURCE_DERIVED: 1 });
const FORMAT_CLASS = Object.freeze({ openapi: 'CONFIRMED_FROM_SPEC', har: 'OBSERVED_TRAFFIC', postman: 'DOCUMENTED_EXAMPLE', curl: 'DOCUMENTED_EXAMPLE' });
const array = value => Array.isArray(value) ? value : [];

/** `https://host/v1/orders/{id}` and `/v1/orders/:orderId` are the same operation. */
function routeKey(method, path) {
  let route = String(path || '').split(/[?#]/, 1)[0];
  // An absolute URL percent-encodes braces; decode so `{id}` matches its relative twin.
  try { route = decodeURIComponent(new URL(route).pathname); } catch { /* already a path */ }
  route = route.replace(/^@[tsr]\.[\w.-]+/, '').replace(/\{[^}]*\}|:[A-Za-z_][\w-]*|<[^>]*>/g, '{}').replace(/\/+$/, '') || '/';
  return `${String(method || '').toUpperCase()} ${route}`;
}
const displayPath = path => { try { return decodeURIComponent(new URL(path).pathname); } catch { return String(path || '').replace(/^@[tsr]\.[\w.-]+/, '') || '/'; } };

function parseHint(value) {
  const match = /^\s*(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)?\s*(\/\S*)/i.exec(String(value || ''));
  return match ? { method: (match[1] || '').toUpperCase() || null, path: match[2] } : null;
}

function comprehendContract({ storyContracts, repositoryApi, hint } = {}) {
  const endpoints = new Map();
  const gaps = [];
  const sourcesUsed = [];
  const touch = (method, path) => {
    const key = routeKey(method, path);
    if (!endpoints.has(key)) endpoints.set(key, { key, method: String(method).toUpperCase(), path: displayPath(path), evidence: [], headers: new Set(), query_names: new Set(),
      response_paths: new Set(), required_parameters: [], status_codes: [], auth: new Set(), body_formats: new Set() });
    return endpoints.get(key);
  };

  for (const source of array(storyContracts?.sources)) {
    if (source.status !== 'available') {
      gaps.push(`The ${source.source_format || 'API'} source ${source.attachment_id || ''} could not be used (${String(source.status).replace(/_/g, ' ')}).`.replace('  ', ' '));
      continue;
    }
    sourcesUsed.push({ kind: 'story_attachment', format: source.source_format, id: source.attachment_id, operations: array(source.operations).length });
    const evidenceClass = FORMAT_CLASS[source.source_format] || 'DOCUMENTED_EXAMPLE';
    for (const operation of array(source.operations)) {
      const endpoint = touch(operation.method, operation.endpoint);
      endpoint.evidence.push({ evidence_class: evidenceClass, kind: 'story_attachment', format: source.source_format, ref: source.attachment_id });
      array(operation.header_names).forEach(name => endpoint.headers.add(name));
      array(operation.query_names).forEach(name => endpoint.query_names.add(name));
      array(operation.response_paths).forEach(path => endpoint.response_paths.add(path));
      if (operation.auth_type) endpoint.auth.add(operation.auth_type); else if (operation.requires_authentication) endpoint.auth.add('required');
      if (operation.body_format) endpoint.body_formats.add(operation.body_format);
      for (const status of [...array(operation.observed_status_codes), ...array(operation.documented_status_examples_or_checks)]) {
        endpoint.status_codes.push({ status, evidence_class: evidenceClass, ref: source.attachment_id });
      }
    }
  }

  const candidates = array(repositoryApi?.candidates);
  if (candidates.length) sourcesUsed.push({ kind: 'repository_agent', id: repositoryApi?.attachment?.id || null, operations: candidates.length });
  for (const item of candidates) {
    if (!item?.method || !item?.path) continue;
    const endpoint = touch(item.method, item.path);
    endpoint.evidence.push({ evidence_class: 'SOURCE_DERIVED', kind: 'repository', ref: item.evidence ? `${item.evidence.path}:${item.evidence.line}` : item.id || null });
    for (const parameter of array(item.required_parameters)) {
      if (!endpoint.required_parameters.some(known => known.name === parameter.name && known.location === parameter.location)) endpoint.required_parameters.push(parameter);
    }
    if (item.requires_authentication) endpoint.auth.add('required');
    if (Number.isInteger(item.expected_status)) endpoint.status_codes.push({ status: item.expected_status, evidence_class: 'SOURCE_DERIVED', ref: item.id || null });
  }

  const ambiguities = [];
  const ambiguity = (area, detail, required_confirmation) => ambiguities.push({ id: `AMB-C${String(ambiguities.length + 1).padStart(3, '0')}`, area, detail, required_confirmation });
  const result = [...endpoints.values()].sort((a, b) => a.key.localeCompare(b.key)).map((endpoint, index) => {
    const best = Math.max(0, ...endpoint.evidence.map(item => RANK[item.evidence_class] || 0));
    const evidence_class = Object.keys(RANK).find(name => RANK[name] === best) || 'SOURCE_DERIVED';
    const byStatus = new Map();
    for (const item of endpoint.status_codes) {
      if (!byStatus.has(item.status)) byStatus.set(item.status, new Set());
      byStatus.get(item.status).add(item.evidence_class);
    }
    const id = `EP-${String(index + 1).padStart(3, '0')}`;
    const successes = [...byStatus.keys()].filter(status => status >= 200 && status < 300);
    if (successes.length > 1) ambiguity(`${endpoint.method} ${endpoint.path}`, `Sources disagree on the success status: ${successes.sort().join(' vs ')}.`, 'Confirm the success status for this operation.');
    if (evidence_class === 'SOURCE_DERIVED') {
      ambiguity(`${endpoint.method} ${endpoint.path}`, 'Only repository source evidences this operation; status codes and any enumeration values are source-derived and not confirmed against a deployed specification.',
        'Attach an OpenAPI document, Postman collection or HAR capture, or confirm the values with the owning team.');
    } else if (evidence_class === 'DOCUMENTED_EXAMPLE' && !byStatus.size) {
      ambiguity(`${endpoint.method} ${endpoint.path}`, 'The only evidence is a request example with no response, so the expected status and body are not established.', 'Confirm the expected response from the specification or an observed response.');
    }
    if (endpoint.auth.has('required') && endpoint.auth.size === 1) ambiguity(`${endpoint.method} ${endpoint.path}`, 'The operation requires authentication but the scheme is not evidenced.', 'Confirm the authentication scheme and the account to test with.');
    return {
      id, method: endpoint.method, path: endpoint.path, evidence_class,
      confidence: evidence_class === 'CONFIRMED_FROM_SPEC' ? 'confirmed' : byStatus.size && evidence_class !== 'SOURCE_DERIVED' ? 'partially_confirmed' : 'pending',
      evidence: endpoint.evidence,
      headers: [...endpoint.headers].sort(), query_names: [...endpoint.query_names].sort(), response_paths: [...endpoint.response_paths].sort(),
      required_parameters: endpoint.required_parameters, auth: [...endpoint.auth].sort(), body_formats: [...endpoint.body_formats].sort(),
      status_codes: [...byStatus].sort((a, b) => a[0] - b[0]).map(([status, classes]) => ({ status, evidence_classes: [...classes].sort() })),
      enumerations: { status: 'not_evidenced', note: 'Reviewed API sources reduce request bodies to shapes, so enumeration values are not available as evidence.' }
    };
  });

  const declared = parseHint(hint);
  let matched = null;
  if (declared) {
    const wanted = routeKey(declared.method || '', declared.path);
    const found = result.find(endpoint => declared.method ? routeKey(endpoint.method, endpoint.path) === wanted : routeKey('', endpoint.path).slice(1) === wanted.slice(1));
    matched = found?.id || null;
    if (!found) ambiguity(`${declared.method || ''} ${declared.path}`.trim(), 'The story names this endpoint but no attached source or repository route evidences it.', 'Confirm the route, or attach the source that documents it.');
  }
  if (!result.length) gaps.push('No API contract evidence is available. Attach an OpenAPI, Postman, HAR or cURL source to the Story, or run the repository API agent, before relying on contract-level scenarios.');
  return {
    endpoints: result, story_endpoint: { declared: hint || null, matched }, ambiguities, coverage_gaps: gaps, sources_used: sourcesUsed,
    summary: { endpoint_count: result.length, confirmed: result.filter(item => item.confidence === 'confirmed').length,
      ambiguity_count: ambiguities.length, has_evidence: result.length > 0 }
  };
}

module.exports = { comprehendContract, routeKey, parseHint, RANK };
