const { parseExpressionAt } = require('acorn');
const { normalizeParameterKey } = require('@hellotest/platform/backend/src/utils/stepParameterResolution');
const { nativeConstraintValiditySource } = require("../build/automationNativeValidity");
const { fieldValidationStateSource } = require("../build/automationFieldValidity");
const { effectiveInputTypeSource } = require("../build/automationInputType");
const {compositeParameterSource,hasInvalidParameterTemplate}=require("../parameters/automationParameterTemplates");
const { recordedScopedSelectionLocatorSource } = require("../build/automationOptionParameterBinding");

const MAX_SOURCE = 64_000, MAX_OPERATIONS = 250, MAX_STRING = 2_000;
const methods = new Map([
  ['getbyrole', 'getByRole'], ['getbylabel', 'getByLabel'], ['getbyplaceholder', 'getByPlaceholder'],
  ['getbytext', 'getByText'], ['getbytestid', 'getByTestId'], ['getbytitle', 'getByTitle'], ['getbyalttext', 'getByAltText']
]);
const actions = new Map([
  ['browser_click', 'click'], ['browser_fill', 'fill'], ['browser_press_key', 'press'],
  ['browser_select_option', 'selectOption'], ['browser_hover', 'hover'],
  ['browser_check', 'check'], ['browser_uncheck', 'uncheck']
]);
const conditions = new Map([
  ['visible', 'toBeVisible'], ['hidden', 'toBeHidden'], ['enabled', 'toBeEnabled'],
  ['disabled', 'toBeDisabled'], ['editable', 'toBeEditable'], ['checked', 'toBeChecked'], ['unchecked', 'not.toBeChecked']
]);
const pageAssertions = new Set(['url', 'url_contains', 'title', 'title_normalized']);
const valueAssertions = new Set(['text', 'text_contains', 'text_content', 'text_content_contains', 'value', 'input_type', 'count', ...pageAssertions]);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const bounded = value => typeof value === 'string' && value.length <= MAX_STRING;
const literal = node => node?.type === 'Literal' && typeof node.value === 'string' && !node.regex ? node.value
  : node?.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : null;
const quoted = value => JSON.stringify(value);
const normalizeText = value => value.replace(/\s+/g, ' ').trim();
const validRecordedFramePath = frame => Array.isArray(frame) && frame.length >= 1 && frame.length <= 3
  && frame.every(selector => bounded(selector) && selector.trim() && !/^(?:page\.)?(?:frameLocator|locator|getBy\w+)\s*\(/.test(selector.trim()));

const capturedScopePattern = /^(?:#(?:[\w-]|\\(?:[0-9a-f]{1,6} ?|[^\r\n]))+|(?:[a-z][\w-]*)?\[(?:data-testid|data-test|data-qa|data-cy|data-test-id|data-pw|name|aria-label|aria-labelledby)="(?:[^"\\\u0000-\u001f\u007f]|\\[^\r\n])+"\])$/i;

// Keep this closed grammar aligned with TestEngine's repository resolver.
function parseScopedRepositoryLocator(input) {
  if (typeof input !== 'string') return null;
  const source = input.trim();
  if (source.length > 1_000 || !/^(?:page\.)?locator\s*\(/.test(source)) return null;
  let node;
  try { node = parseExpressionAt(source, 0, { ecmaVersion: 'latest' }); } catch { return null; }
  const member = node.callee;
  if (node.type !== 'CallExpression' || node.optional || !['', ';'].includes(source.slice(node.end).trim())
    || member?.type !== 'MemberExpression' || member.computed || member.optional || node.arguments.length !== 2) return null;
  const method = member.property.name;
  if (method !== 'getByRole' && method !== 'getByLabel') return null;
  const owner = member.object;
  if (owner.type !== 'CallExpression' || owner.optional || owner.arguments.length !== 1
    || !/^(?:page\.)?locator$/.test(source.slice(owner.callee.start, owner.callee.end))) return null;
  const [anchor] = owner.arguments, [identity, settings] = node.arguments;
  if (anchor.type !== 'Literal' || typeof anchor.value !== 'string' || anchor.value.length > 500
    || !capturedScopePattern.test(anchor.value) || /^#(?:body|html)$/i.test(anchor.value)) return null;
  const value = identity.type === 'Literal' ? literal(identity) : null;
  if (!value?.trim() || value.length > 160 || settings.type !== 'ObjectExpression'
    || settings.properties.length !== (method === 'getByRole' ? 2 : 1)) return null;
  let exact = false, name;
  for (const property of settings.properties) {
    const key = property.key?.name ?? property.key?.value;
    if (property.type !== 'Property' || property.kind !== 'init' || property.computed || property.method || property.shorthand) return null;
    if (key === 'exact' && !exact && property.value.type === 'Literal' && property.value.value === true) exact = true;
    else if (key === 'name' && method === 'getByRole' && name === undefined) name = literal(property.value);
    else return null;
  }
  if (!exact || (method === 'getByRole' && (!/^[a-z][a-z0-9-]{0,63}$/.test(value) || !name?.trim() || name.length > 160))) return null;
  return { scope: anchor.value, method, value, options: { exact: true, ...(name ? { name } : {}) } };
}

/** A single reviewed data value may name an exact accessible role locator. */
function recordedRoleNameParameter(input) {
  if (!bounded(input) || !/^(?:page\.)?getByRole\s*\(/.test(input.trim()) || !input.includes('params')) return null;
  let node;
  try { node = parseExpressionAt(input.trim(), 0, { ecmaVersion: 'latest' }); } catch { return null; }
  if (node.type !== 'CallExpression' || node.optional || node.end !== input.trim().length || node.arguments.length !== 2) return null;
  const callee = node.callee;
  if (!(callee.type === 'Identifier' && callee.name === 'getByRole'
    || callee.type === 'MemberExpression' && !callee.computed && !callee.optional && callee.object?.type === 'Identifier' && callee.object.name === 'page' && callee.property?.name === 'getByRole')) return null;
  const role = literal(node.arguments[0]);
  const options = node.arguments[1];
  if (node.arguments[0].type !== 'Literal' || !role || !/^[a-z][a-z0-9-]{0,63}$/.test(role) || options.type !== 'ObjectExpression' || options.properties.length !== 2) return null;
  let key, exact = false;
  for (const item of options.properties) {
    if (item.type !== 'Property' || item.kind !== 'init' || item.computed || item.method || item.shorthand) return null;
    const property = item.key?.name ?? item.key?.value;
    const value = item.value;
    if (property === 'exact' && value.type === 'Literal' && value.value === true && !exact) exact = true;
    else if (property === 'name' && !key && value.type === 'MemberExpression' && value.computed && !value.optional && value.object?.type === 'Identifier' && value.object.name === 'params' && value.property?.type === 'Literal') {
      const raw = literal(value.property);
      if (!raw || !/^[tsr]\./.test(raw) || /[\u0000-\u001f\u007f]/.test(raw)) return null;
      key = normalizeParameterKey(raw, 't');
      if (key !== raw || !key.slice(2).trim()) return null;
    } else return null;
  }
  return key && exact ? { role, key } : null;
}

/** Render the same closed locator grammar as TestEngine's repository resolver.
 * MCP semantic expressions default to exact:true; native Playwright does not.
 * Spell defaults out instead of silently widening a confirmed locator. */
function recordedLocatorSource(input, frame) {
  if (frame !== undefined && !validRecordedFramePath(frame)) return null;
  if (!bounded(input) || !input.trim()) return null;
  let source = input.trim();
  const boundRole = recordedRoleNameParameter(source);
  if (boundRole) {
    const root = 'page' + (frame || []).map(selector => `.frameLocator(${quoted(selector)})`).join('');
    return `${root}.getByRole(${quoted(boundRole.role)}, { name: params[${quoted(boundRole.key)}], exact: true })`;
  }
  const scoped = parseScopedRepositoryLocator(source);
  if (scoped) {
    const root = 'page' + (frame || []).map(selector => `.frameLocator(${quoted(selector)})`).join('');
    return `${root}.locator(${quoted(scoped.scope)}).${scoped.method}(${quoted(scoped.value)}, ${quoted(scoped.options)})`;
  }
  const scopedSelection = recordedScopedSelectionLocatorSource(source);
  if (scopedSelection) return scopedSelection.replace(/^page\b/, 'page' + (frame || []).map(selector => `.frameLocator(${quoted(selector)})`).join(''));
  if (/^(?:page\.)?(?:getByRole|getByLabel|getByPlaceholder|getByText|getByTestId|getByTitle|getByAltText|locator)\s*\(/i.test(source) && source.endsWith(';')) {
    let parsed;try { parsed = parseExpressionAt(source, 0, { ecmaVersion: 'latest' }); } catch { return null; }
    if (source.slice(parsed.end).trim() !== ';') return null;
    source = source.slice(0, parsed.end).trimEnd();
  }
  const suffix = source.match(/\.(nth\(\s*(\d+)\s*\)|first\(\s*\)|last\(\s*\))$/);
  const base = suffix ? source.slice(0, suffix.index) : source;
  if (!base.trim()) return null;
  if (suffix && (/\.(?:first|last|nth)\(/.test(base) || suffix[2] !== undefined && Number(suffix[2]) > 2_000)) return null;
  const semantic = base.match(/^(?:page\.)?(getByRole|getByLabel|getByPlaceholder|getByText|getByTestId|getByTitle|getByAltText|locator)\s*\(/i);
  let result;
  if (semantic) {
    let node;
    try { node = parseExpressionAt(base, 0, { ecmaVersion: 'latest' }); } catch { return null; }
    if (node.type !== 'CallExpression' || node.optional || node.end !== base.length || node.arguments.length < 1 || node.arguments.length > 2) return null;
    const callee = node.callee;
    const calledMethod = callee.type === 'Identifier' ? callee.name : callee.type === 'MemberExpression' && !callee.computed && !callee.optional && callee.object?.type === 'Identifier' && callee.object.name.toLowerCase() === 'page' ? callee.property.name : null;
    if (calledMethod?.toLowerCase() !== semantic[1].toLowerCase()) return null;
    const value = literal(node.arguments[0]), method = semantic[1].toLowerCase(), options = { exact: true };
    if (!bounded(value)) return null;
    if (node.arguments.length === 2) {
      const object = node.arguments[1], seen = new Set();
      if (object.type !== 'ObjectExpression' || ['locator', 'getbytestid'].includes(method) && object.properties.length) return null;
      for (const property of object.properties) {
        const key = property.key?.name ?? property.key?.value;
        if (property.type !== 'Property' || property.computed || property.method || property.shorthand || seen.has(key)) return null;
        seen.add(key);
        if (key === 'name' && method === 'getbyrole' && bounded(literal(property.value))) options.name = literal(property.value);
        else if (key === 'exact' && property.value?.type === 'Literal' && typeof property.value.value === 'boolean') options.exact = property.value.value;
        else return null;
      }
    }
    if (method === 'locator') {
      if (/^(?:page\.)?(?:frameLocator|getBy\w+|locator)\s*\(/i.test(value.trim()) || /\.(?:first\(\s*\)|last\(\s*\)|nth\(\s*\d+\s*\))$/.test(value.trim())) return null;
      result = `page.locator(${quoted(value)})`;
    } else result = `page.${methods.get(method)}(${quoted(value)}${method === 'getbytestid' ? '' : `, ${JSON.stringify(options)}`})`;
  } else {
    if (/^(?:page\.)?(?:frameLocator|getBy\w+)\s*\(/i.test(base)
      || /^(?:page|playwrightPage)(?:\?\.|\.)?(?:getBy\w+|locator)\s*(?:\?\.)?\s*\(/i.test(base)
      || /^(?:page|playwrightPage)\s*\[\s*["'](?:getBy\w+|locator)["']/i.test(base)
      || /^(?:getBy\w+|locator)\s*\?\./i.test(base)) return null;
    const role = base.match(/^role=([^\[]+)(?:\[name=["']?(.+?)["']?\])?$/i);
    if (role) result = `page.getByRole(${quoted(role[1].trim())}${role[2] ? `, ${JSON.stringify({ name: role[2], exact: !/\bexact\s*:\s*false\b/i.test(base) })}` : ''})`;
    else {
      const alias = base.match(/^(text|label|placeholder|title|alt|alttext|testid|data-testid)=(.+)$/i);
      if (alias) {
        const name = alias[1].toLowerCase(), value = alias[2].replace(/^["']|["']$/g, '');
        const method = ({ text: 'getByText', label: 'getByLabel', placeholder: 'getByPlaceholder', title: 'getByTitle', alt: 'getByAltText', alttext: 'getByAltText', testid: 'getByTestId', 'data-testid': 'getByTestId' })[name];
        const exact = ['label', 'placeholder'].includes(name) ? !/\bexact\s*:\s*false\b/i.test(base) : true;
        result = `page.${method}(${quoted(value)}${method === 'getByTestId' ? '' : `, ${JSON.stringify({ exact })}`})`;
      } else result = `page.locator(${quoted(base.replace(/^xpath=/i, 'xpath='))})`;
    }
  }
  const root = 'page' + (frame || []).map(selector => `.frameLocator(${quoted(selector)})`).join('');
  return result.replace(/^page\b/, root) + (suffix ? suffix[2] === undefined ? `.${suffix[1].startsWith('last') ? 'last' : 'first'}()` : `.nth(${Number(suffix[2])})` : '');
}

function parameterKey(value) {
  if (/^@(?:(?:t|s|r)\.)?(?:[A-Za-z][A-Za-z0-9_-]*|\[(?:\\.|[^\]\\\r\n])+\])$/i.test(value)) return normalizeParameterKey(value, 'r');
  if (!/^params\s*\[/.test(value)) return null;
  try {
    const node = parseExpressionAt(value, 0, { ecmaVersion: 'latest' });
    const key = node.type === 'MemberExpression' && node.computed && !node.optional && node.object?.name === 'params' ? literal(node.property) : null;
    return node.end === value.length && key && /^@?[tsr]\./i.test(key) ? normalizeParameterKey(key, 't') : null;
  } catch { return null; }
}

const valueSource = value => {
  const key=parameterKey(value);
  if(!key)return quoted(value);
  if(/^params\s*\[/.test(value))return `params[${quoted(key)}]`;
  const [scope,...parts]=key.split("."),name=parts.join(".");
  return quoted(/^[a-z][a-z0-9_-]*$/i.test(name)?`@${key}`:`@${scope}.[${name.replace(/\\/g,'\\\\').replace(/\]/g,'\\]')}]`);
};
const normalizedValueSource = value => parameterKey(value) ? `String(params[${quoted(parameterKey(value))}]).replace(/\\s+/g, " ").trim()` : compositeParameterSource(value) ? `${compositeParameterSource(value)}.replace(/\\s+/g, " ").trim()` : quoted(normalizeText(value));

function assertionSource(args, { target: reusedTarget, readers = {} } = {}) {
  if(['text','text_contains','text_content','text_content_contains','title','title_normalized'].includes(args.assertion)&&hasInvalidParameterTemplate(args.value))return null;
  const page = pageAssertions.has(args.assertion), needsValue = valueAssertions.has(args.assertion);
  const keys = ['assertion', ...(page ? [] : ['locator', ...(Object.hasOwn(args, 'frame') ? ['frame'] : [])]), ...(needsValue ? ['value'] : [])];
  if (Object.keys(args).length !== keys.length || keys.some(key => !Object.hasOwn(args, key))) return null;
  const target = page ? 'page' : reusedTarget || recordedLocatorSource(args.locator, args.frame);
  if (!target) return null;
  const condition = conditions.get(args.assertion);
  if (condition) return `await expect(${target}).${condition}();`;
  if (['valid', 'invalid'].includes(args.assertion)) return `await expect.poll(() => ${target}.evaluate(${readers.native || nativeConstraintValiditySource}), { timeout: 8000 }).toBe(${args.assertion === 'valid'});`;
  if (args.assertion === 'field_valid') return `await expect.poll(() => ${target}.evaluate(${readers.field || fieldValidationStateSource}), { timeout: 8000 }).toBe(true);`;
  if (args.assertion === 'input_type') return `await expect.poll(() => ${target}.evaluate(${readers.inputType || effectiveInputTypeSource}), { timeout: 8000 }).toBe(${valueSource(args.value)});`;
  if (args.assertion === 'count') {
    if (parameterKey(args.value)) return `await expect(${target}).toHaveCount(Number(params[${quoted(parameterKey(args.value))}]));`;
    if (!/^(?:0|[1-9]\d{0,3})$/.test(args.value) || Number(args.value) > 2_000) return null;
    return `await expect(${target}).toHaveCount(${Number(args.value)});`;
  }
  if (['value', 'text_content', 'text_content_contains'].includes(args.assertion)) return `await expect(${target}).${({ value: 'toHaveValue', text_content: 'toHaveText', text_content_contains: 'toContainText' })[args.assertion]}(${valueSource(args.value)});`;
  if (args.assertion === 'title_normalized') return `await expect(page).toHaveTitle(${valueSource(args.value)});`;
  // Native toHaveText uses textContent and strips zero-width characters. MCP's
  // visible-text modes use innerText and whitespace normalization only. Poll
  // these exact reads rather than changing the assertion's meaning.
  if (['text', 'text_contains'].includes(args.assertion)) {
    const actual = `(await ${target}.innerText()).replace(/\\s+/g, " ").trim()`, expected = normalizedValueSource(args.value);
    const compare = args.assertion === 'text' ? `${actual} === ${expected}` : `${actual}.includes(${expected})`;
    return `await expect.poll(async () => (await ${target}.isVisible()) && (${compare})).toBe(true);`;
  }
  if (args.assertion === 'title') return `await expect.poll(async () => await page.title()).toBe(${valueSource(args.value)});`;
  if (args.assertion === 'url') {
    if (!parameterKey(args.value)) try { const url = new URL(args.value); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null; } catch { return null; }
    return `await expect.poll(() => page.url()).toBe(${valueSource(args.value)});`;
  }
  if (args.assertion === 'url_contains' && args.value) return `await expect.poll(() => page.url()).toContain(${valueSource(args.value)});`;
  return null;
}

/** Compile only a host's confirmed operation ledger. This pure renderer does
 * not establish execution, validate receipts or authorize browser interaction;
 * the caller must retain that provenance outside model-controlled JSON. */
function compileRecordedProgram(requests, { layout = 'compact' } = {}) {
  if (!['compact', 'inline'].includes(layout)) return null;
  if (!Array.isArray(requests) || !requests.length || requests.length > MAX_OPERATIONS) return null;
  const lines = []; let assertionCount = 0;
  for (const request of requests) {
    if (!record(request) || typeof request.name !== 'string' || !record(request.arguments) || Object.entries(request.arguments).some(([key, value]) => key === 'frame' ? !validRecordedFramePath(value) : !bounded(value))) return null;
    const args = request.arguments; let source;
    if (request.name === 'browser_navigate') {
      if (Object.keys(args).length !== 1 || !Object.hasOwn(args, 'url')) return null;
      if(!parameterKey(args.url))try { const url = new URL(args.url); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null; } catch { return null; }
      source = `await page.goto(${valueSource(args.url)});`;
    } else if (actions.has(request.name)) {
      const field = request.name === 'browser_press_key' ? 'key' : ['browser_fill', 'browser_select_option'].includes(request.name) ? 'value' : null;
      if (Object.keys(args).length !== (field ? 2 : 1) + (Object.hasOwn(args, 'frame') ? 1 : 0) || !Object.hasOwn(args, 'locator') || field && !Object.hasOwn(args, field)) return null;
      const target = recordedLocatorSource(args.locator, args.frame);
      if (!target) return null;
      source = `await ${target}.${actions.get(request.name)}(${field ? valueSource(args[field]) : ''});`;
    } else if (request.name === 'browser_assert') {
      source = assertionSource(args); assertionCount++;
    } else return null;
    if (!source) return null;
    lines.push(source);
    if (layout === 'inline' && lines.join('\n').length > MAX_SOURCE) return null;
  }
  if (layout === 'compact') {
    // Locators are lazy queries, not ElementHandles: one declaration remains
    // safe across rerenders and navigation. Reuse only identical native
    // expressions, never guessed aliases of different observed controls.
    const counts = new Map(), readerCounts = { native: 0, field: 0, inputType: 0 };
    for (const request of requests) {
      const target = request.arguments.locator && recordedLocatorSource(request.arguments.locator, request.arguments.frame);
      if (target) counts.set(target, (counts.get(target) || 0) + 1);
      if (request.name === 'browser_assert') {
        if (['valid', 'invalid'].includes(request.arguments.assertion)) readerCounts.native++;
        if (request.arguments.assertion === 'field_valid') readerCounts.field++;
        if (request.arguments.assertion === 'input_type') readerCounts.inputType++;
      }
    }
    const declarations = [], targets = new Map(), readers = {};
    for (const [target, count] of counts) if (count > 1) {
      const name = `object${targets.size + 1}`;
      targets.set(target, name); declarations.push(`const ${name} = ${target};`);
    }
    // Keep the exact bounded reader once when more than one field needs it.
    // The closed parser recognizes the complete function AST, not its name.
    for (const [kind, count] of Object.entries(readerCounts)) if (count > 1) {
      const name = kind === 'native' ? 'readNativeValidity' : kind === 'field' ? 'readFieldValidity' : 'readInputType';
      readers[kind] = name;
      declarations.push(`const ${name} = ${kind === 'native' ? nativeConstraintValiditySource : kind === 'field' ? fieldValidationStateSource : effectiveInputTypeSource};`);
    }
    for (const [index, request] of requests.entries()) {
      const target = targets.get(recordedLocatorSource(request.arguments.locator, request.arguments.frame));
      if (request.name === 'browser_assert') lines[index] = assertionSource(request.arguments, { target, readers });
      else if (target && actions.has(request.name)) {
        const field = request.name === 'browser_press_key' ? 'key' : ['browser_fill', 'browser_select_option'].includes(request.name) ? 'value' : null;
        lines[index] = `await ${target}.${actions.get(request.name)}(${field ? valueSource(request.arguments[field]) : ''});`;
      }
    }
    lines.unshift(...declarations);
  }
  const source = lines.join('\n');
  if (source.length > MAX_SOURCE) return null;
  return { source, operation_count: requests.length, assertion_count: assertionCount };
}

module.exports = { compileRecordedProgram, parseScopedRepositoryLocator, recordedLocatorSource, recordedRoleNameParameter, validRecordedFramePath };
