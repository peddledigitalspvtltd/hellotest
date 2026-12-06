const annotation = new Set(['title', 'description', 'example', 'examples', 'default', 'deprecated', 'readOnly', 'writeOnly', 'externalDocs', '$comment']);
const primitive = new Set(['null', 'boolean', 'object', 'array', 'number', 'string', 'integer']);
const boundedIntegers = new Map([
  ['minLength', 'string'], ['maxLength', 'string'], ['minItems', 'array'], ['maxItems', 'array'],
  ['minProperties', 'object'], ['maxProperties', 'object']
]);
const numeric = new Set(['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf']);
const escapePointer = value => value.replace(/~/g, '~0').replace(/\//g, '~1');

/** Convert a closed, bounded subset that the runners' strict draft-07 Ajv accepts. */
function portableSchema(root, resolve) {
  let visited = 0;
  function convert(input, parents = []) {
    if (parents.length > 14 || ++visited > 180) throw new Error('Schema budget exceeded');
    const source = resolve(input);
    if (typeof source === 'boolean') return source;
    if (!source || typeof source !== 'object' || Array.isArray(source) || parents.includes(source)) throw new Error('Unsupported response schema');
    if (input !== source && Object.keys(input).some(key => key !== '$ref' && !annotation.has(key))) throw new Error('Reference has sibling constraints');
    const output = {};
    const visit = value => convert(value, [...parents, source]);
    const type = source.type;
    if (type !== undefined && !primitive.has(type)) throw new Error('Unsupported response schema type');
    for (const [key, value] of Object.entries(source)) {
      if (annotation.has(key) || key.startsWith('x-')) continue;
      if (key === 'type') output.type = value;
      else if (key === 'properties' && type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
        output.properties = Object.fromEntries(Object.entries(value).map(([name, field]) => [name, visit(field)]));
      } else if (key === 'required' && type === 'object' && Array.isArray(value) && value.every(name => typeof name === 'string' && Object.hasOwn(source.properties || {}, name)) && new Set(value).size === value.length) output.required = value;
      else if (key === 'additionalProperties' && type === 'object') output[key] = visit(value);
      else if (key === 'items' && type === 'array' && !Array.isArray(value)) output.items = visit(value);
      else if (key === 'uniqueItems' && type === 'array' && typeof value === 'boolean') output[key] = value;
      else if (key === 'nullable' && type && typeof value === 'boolean') output[key] = value;
      else if (key === 'const' || key === 'enum' && Array.isArray(value) && value.length && new Set(value.map(item => JSON.stringify(item))).size === value.length) output[key] = value;
      else if (boundedIntegers.get(key) === type && boundedIntegers.has(key) && Number.isInteger(value) && value >= 0) output[key] = value;
      else if (numeric.has(key) && ['number', 'integer'].includes(type) && Number.isFinite(value) && (key !== 'multipleOf' || value > 0)) output[key] = value;
      else throw new Error('Unsupported response schema keyword');
    }
    return output;
  }
  const schema = convert(root);
  const encoded = JSON.stringify(schema);
  return schema && typeof schema === 'object' && Object.keys(schema).length && encoded.length <= 12000 ? encoded : null;
}

export function openApiJsonResponseValidation(response, resolve, warnings) {
  const json = Object.entries(response?.content || {}).filter(([media]) => /^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(media));
  const schemas = json.length ? json.map(([, media]) => media?.schema) : [response?.schema];
  if (!schemas.some(schema => schema !== undefined)) return undefined;
  try {
    const candidates = schemas.map(schema => portableSchema(schema, resolve));
    if (candidates[0] && candidates.every(candidate => candidate === candidates[0])) return { kind: 'json_schema', expected: candidates[0] };
  } catch { /* The documented schema needs to remain a visible authoring question. */ }
  warnings.add('A documented response schema needs review. Its shape could not be converted into an equivalent test assertion.');
}

/** Use described examples, defaults and constants to assemble a minimal JSON
 * request. A fictional name or description is safe only for an unconstrained
 * string field. IDs, credentials and service-owned prerequisites stay inputs. */
export function openApiRequestExample(schema, resolve) {
  let count = 0;
  function visit(input, key = '', ancestors = []) {
    if (ancestors.length > 12 || ++count > 150) return undefined;
    const target = resolve(input);
    if (!target || typeof target !== 'object' || Array.isArray(target) || ancestors.includes(target) || target.readOnly) return undefined;
    if (Object.hasOwn(target, 'example')) return target.example;
    if (Array.isArray(target.examples) && target.examples.length) return target.examples[0];
    if (Object.hasOwn(target, 'default')) return target.default;
    if (Object.hasOwn(target, 'const')) return target.const;
    if (Array.isArray(target.enum) && target.enum.length === 1) return target.enum[0];
    if (['allOf', 'anyOf', 'oneOf', 'if', 'not', 'dependentRequired', 'dependencies', 'patternProperties', 'unevaluatedProperties', 'propertyNames'].some(name => Object.hasOwn(target, name))) return undefined;
    if (target.type === 'object' && !target.enum) {
      const required = target.required || [];
      if (!Array.isArray(required) || required.length < (target.minProperties || 0) || required.length > (target.maxProperties ?? Infinity)) return undefined;
      const entries = [];
      for (const name of required) {
        const property = target.properties?.[name];
        if (resolve(property)?.readOnly) continue;
        const value = visit(property, name, [...ancestors, target]);
        if (value === undefined) return undefined;
        entries.push([name,value]);
      }
      if (!entries.length || entries.length < (target.minProperties || 0)) return undefined;
      return Object.fromEntries(entries);
    }
    if (target.type !== 'string' || target.pattern || target.format || target.enum || target.contentMediaType || target.contentEncoding) return undefined;
    const sample = /^(?:name|title|description|display[_-]?name)$/i.test(key) ? 'QA sample' : undefined;
    return sample && sample.length >= (target.minLength || 0) && sample.length <= (target.maxLength ?? Infinity) ? sample : undefined;
  }
  try { return visit(schema); } catch { return undefined; }
}

function responsePath(expression) {
  if (typeof expression !== 'string') return null;
  const header = /^\$response\.header\.([a-z][a-z0-9_-]{0,100})$/i.exec(expression);
  if (header && !/^(?:set-cookie|cookie|authorization|proxy-authorization)$/i.test(header[1])) return `header:${header[1].toLowerCase()}`;
  if (!expression.startsWith('$response.body#/')) return null;
  try {
    const parts = decodeURIComponent(expression.slice('$response.body#'.length)).slice(1).split('/');
    if (parts.length > 12 || parts.some(part => /~(?![01])/.test(part))) return null;
    const keys = parts.map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
    if (!keys.every(key => /^[A-Za-z_][A-Za-z0-9_-]{0,100}$|^(?:0|[1-9][0-9]{0,7})$/.test(key)) || keys.some(key => ['constructor','prototype','__proto__'].includes(key))) return null;
    return '$' + keys.map(key => /^\d/.test(key) ? `[${key}]` : /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? `.${key}` : `['${key}']`).join('');
  } catch { return null; }
}

const ID_FIELD = /^(?:id|[a-z][a-z0-9]*[_-]?id)$/i;
const jsonSchemaOf = response => {
  const media = Object.entries(response?.content || {}).find(([type]) => /^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(type));
  return media ? media[1]?.schema : response?.schema;
};

/**
 * REST routes say which call produces the id a later call needs: POST /pets returns an `id`, and GET /pets/{petId} takes it.
 * That relationship is declared as a Link when the author wrote one; when none was written it is read from the route itself,
 * but only when it is unmistakable: one POST, whose route is the exact collection prefix of the consumer's path, and whose
 * documented success response has a string or integer id field that fits the path parameter. Anything less stays a warning.
 * Returns the number of links added (as synthetic Link objects, so the ordering and capture logic is shared).
 */
export function inferOpenApiLinks(operations, resolve) {
  const declaredTargets = new Set();
  for (const source of operations) for (const declared of Object.values(source.response?.links || {})) {
    try { const link = resolve(declared); declaredTargets.add(link?.operationId || link?.operationRef); } catch { /* reported by the linker */ }
  }
  let added = 0;
  for (const target of operations) {
    const targetRef = `#/paths/${escapePointer(target.path)}/${target.method.toLowerCase()}`;
    if (declaredTargets.has(targetRef) || target.operationId && declaredTargets.has(target.operationId)) continue;
    const pathBindings = target.bindings.filter(binding => binding.in === 'path');
    if (!pathBindings.length) continue;
    const parameters = {};
    let producer;
    for (const binding of pathBindings) {
      const candidates = operations.filter(source => source !== target && source.method === 'POST' && source.response
        && target.path.startsWith(`${source.path}/{${binding.name}}`));
      if (candidates.length !== 1) { parameters.__ambiguous = true; break; }
      let schema;
      try { schema = resolve(jsonSchemaOf(candidates[0].response)); } catch { schema = undefined; }
      const properties = schema?.type === 'object' ? schema.properties || {} : {};
      const field = Object.keys(properties).filter(name => ID_FIELD.test(name) && (name === binding.name || name.toLowerCase() === 'id'));
      const exact = field.find(name => name === binding.name) || (field.length === 1 ? field[0] : undefined);
      let fieldType; try { fieldType = resolve(properties[exact])?.type; } catch { fieldType = undefined; }
      if (!exact || !['string', 'integer'].includes(fieldType) || producer && producer !== candidates[0]) { parameters.__ambiguous = true; break; }
      producer = candidates[0];
      parameters[binding.name] = `$response.body#/${exact}`;
    }
    if (parameters.__ambiguous || !producer) continue;
    producer.response = { ...producer.response, links: { ...producer.response.links, [`inferred_${added + 1}`]: { operationRef: targetRef, parameters } } };
    added++;
  }
  return added;
}

/** Apply unambiguous, declared Link dependencies. Never infer relationships
 * from similar field names or choose between independent producers. */
export function linkOpenApiSteps(operations, resolve, warn) {
  const byId = new Map(), byRef = new Map(), proposed = new Map();
  const occupied = new Set((JSON.stringify(operations.map(entry => entry.step)).match(/@r\.[a-z][\w-]*/gi) || []).map(name => name.toLowerCase()));
  for (const entry of operations) {
    if (entry.operationId) byId.set(entry.operationId, byId.has(entry.operationId) ? null : entry);
    byRef.set(`#/paths/${escapePointer(entry.path)}/${entry.method.toLowerCase()}`, entry);
  }
  for (const source of operations) for (const declared of Object.values(source.response?.links || {})) {
    let link;
    try { link = resolve(declared); } catch { warn(); continue; }
    const target = link?.operationId ? byId.get(link.operationId) : byRef.get(link?.operationRef);
    const fields = Object.entries(link?.parameters || {});
    if (!target || source === target || !fields.length || link.requestBody !== undefined || link.server) { warn(); continue; }
    const bindings = fields.map(([name, expression]) => {
      const matches = target.bindings.filter(binding => name === binding.name || name === `${binding.in}.${binding.name}`);
      const extraction = responsePath(expression);
      return matches.length === 1 && extraction && !/(?:^|[:.['_-])(?:access.?token|token|secret|auth|authorization|session|cookie|password|api.?key)(?:$|[\].'_-])/i.test(extraction)
        && !(matches[0].in === 'path' && extraction.startsWith('header:')) ? { ...matches[0], extraction } : null;
    });
    if (bindings.some(binding => !binding) || new Set(bindings.map(binding => `${binding.in}:${binding.name}`)).size !== bindings.length) { warn(); continue; }
    const group = proposed.get(target) || [];
    group.push({ source, bindings });
    proposed.set(target, group);
  }
  const links = new Map();
  for (const [target, group] of proposed) {
    if (group.length === 1) links.set(target, group[0]);
    else warn();
  }
  const ordered = [], emitted = new Set(), remaining = new Set(operations);
  while (remaining.size) {
    const next = [...remaining].find(entry => !links.has(entry) || emitted.has(links.get(entry).source));
    if (!next) { warn(); ordered.push(...remaining); break; }
    remaining.delete(next);
    emitted.add(next);
    const link = links.get(next);
    if (link) {
      for (const binding of link.bindings) {
        const captures = link.source.step.api_request.captures;
        let capture = captures.find(item => item.path === binding.extraction);
        if (!capture) {
          const stem = binding.name.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 45) || 'value';
          const base = `@r.response_${link.source.index}_${stem}_${captures.length + 1}`;
          let parameter = base, suffix = 1;
          while (occupied.has(parameter)) parameter = `${base}_${++suffix}`;
          occupied.add(parameter);
          capture = { path: binding.extraction, parameter };
          captures.push(capture);
        }
        next.apply(binding, capture.parameter);
      }
    }
    ordered.push(next);
  }
  return ordered.map((entry, index) => ({ ...entry.step, step_order: index + 1 }));
}
