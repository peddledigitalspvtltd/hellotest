// Response assertions drawn from a response that was actually observed: a HAR entry or a saved Postman example.
//
// An observed value is not a requirement (an ID, a timestamp and a token all change from one run to the next), but the SHAPE of
// the response is: its status, its media type, and which fields are present with which JSON type. So the assertions are the
// status, the media type, and a JSON Schema built from names and types only. No observed value is ever copied into an assertion.

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const MAX_DEPTH = 6;
const MAX_NODES = 150;
const MAX_SCHEMA_CHARACTERS = 12000;

const jsonType = value => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'object' ? 'object' : typeof value;

/** A JSON Schema for the shape of `value` (null when it cannot be expressed within the bounds). */
export function inferJsonSchema(value) {
  let nodes = 0;
  const visit = (input, depth) => {
    if (++nodes > MAX_NODES) throw new RangeError('too large');
    const type = jsonType(input);
    // A null says the key exists; it does not say the field can never hold a value, so only presence is asserted.
    if (type === 'null') return {};
    if (type === 'string' || type === 'boolean') return { type };
    if (type === 'number') return { type: 'number' };
    if (depth >= MAX_DEPTH) return { type };
    if (type === 'array') {
      if (!input.length) return { type: 'array' };
      const items = input.slice(0, 20).map(item => visit(item, depth + 1));
      return { type: 'array', items: items.reduce(mergeSchemas) };
    }
    if (type !== 'object') return {};
    const keys = Object.keys(input);
    if (keys.some(key => FORBIDDEN_KEYS.has(key))) throw new TypeError('unsupported key');
    return { type: 'object', properties: Object.fromEntries(keys.map(key => [key, visit(input[key], depth + 1)])), ...(keys.length ? { required: keys } : {}) };
  };
  // Two observations of the same position agree only on what both showed: shared type, shared required keys, any property seen.
  function mergeSchemas(left, right) {
    if (left.type !== right.type) return {};
    if (left.type !== 'object') return left.type === 'array' ? { type: 'array', ...(left.items && right.items ? { items: mergeSchemas(left.items, right.items) } : {}) } : left;
    const properties = {};
    for (const key of new Set([...Object.keys(left.properties || {}), ...Object.keys(right.properties || {})])) {
      properties[key] = left.properties?.[key] && right.properties?.[key] ? mergeSchemas(left.properties[key], right.properties[key]) : left.properties?.[key] || right.properties[key];
    }
    const required = (left.required || []).filter(key => (right.required || []).includes(key));
    return { type: 'object', properties, ...(required.length ? { required } : {}) };
  }
  try {
    const schema = visit(value, 0);
    const encoded = JSON.stringify(schema);
    return schema.type && encoded.length <= MAX_SCHEMA_CHARACTERS ? schema : null;
  } catch { return null; }
}

const mediaType = value => String(value || '').split(';', 1)[0].trim().toLowerCase();

/**
 * The status, media-type and shape assertions for one observed response.
 * @param {{status?: number|string, contentType?: string, body?: string}} observed
 */
export function observedResponseValidations({ status, contentType, body } = {}) {
  const validations = [];
  const code = Number(status);
  if (Number.isInteger(code) && code >= 100 && code <= 599) validations.push({ kind: 'status', expected: String(code) });
  const media = mediaType(contentType);
  const json = /^application\/(?:json|[^;]+\+json)$/.test(media);
  if (/^[a-z]+\/[a-z0-9.+-]+$/.test(media)) validations.push({ kind: 'header', target: 'content-type', operator: 'contains', expected: media });
  if (json && typeof body === 'string' && body.length > 0 && body.length <= 64000) {
    let parsed;
    try { parsed = JSON.parse(body); } catch { parsed = undefined; }
    const schema = parsed !== null && typeof parsed === 'object' ? inferJsonSchema(parsed) : null;
    if (schema) validations.push({ kind: 'json_schema', expected: JSON.stringify(schema) });
  }
  return validations;
}
