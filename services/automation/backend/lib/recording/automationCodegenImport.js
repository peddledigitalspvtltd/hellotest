const { parse } = require('acorn');
const { normalizeParameterKey } = require('@hellotest/platform/backend/src/utils/stepParameterResolution');
const { safeRecorderStartUrl } = require('./automationRecorderParameters');
const { recordedLocatorSource } = require('../browser/automationRecordedProgram');

const MAX_SOURCE = 64_000;
const MAX_OPERATIONS = 150;
const MAX_SECTIONS = 100;
const MAX_LITERAL = 8_000;
const MAX_LOCATOR = 4_000;
// Imported Codegen uses only explicit params expressions. A literal @token
// inside a locator, value or expected text must not turn into a binding.
const PARAMETER_EXPRESSIONS_MARKER = '// @hellotest-parameter-bindings expressions-v1';
const privateTarget = /password|passphrase|secret|token|credential|api.?key|passcode|\b(?:pin|otp|mfa|2fa)(?:\b|_)|verification.?code|one.?time.?code|authentication.?code/i;
const secretValue = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9+/_=-]{12,}|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/i;
const property = node => node?.type === 'MemberExpression' && !node.computed && !node.optional ? node.property.name : null;
const call = node => node?.type === 'CallExpression' && !node.optional ? node : null;
const awaited = statement => statement?.type === 'ExpressionStatement' && statement.expression.type === 'AwaitExpression' ? call(statement.expression.argument) : null;
const quote = value => JSON.stringify(value);
const oneLine = value => value.replace(/\s+/g, ' ').trim().slice(0, 120);

class CodegenDiagnostic extends Error {
  constructor(node, code, message) {
    super(message);
    const location = node?.loc?.start || node?.loc;
    this.diagnostic = { code, line: location?.line || 1, column: (location?.column || 0) + 1, message };
  }
}

function unsupported(node, message = 'Use a recorded Playwright action, locator or assertion at this position.') {
  throw new CodegenDiagnostic(node, 'UNSUPPORTED_CODEGEN_SOURCE', message);
}

function privateValue(node) {
  throw new CodegenDiagnostic(node, 'CODEGEN_PRIVATE_INPUT', 'Replace the literal private value with a scoped Test, Suite or Run parameter before importing.');
}

function string(node) {
  const value = node?.type === 'Literal' && typeof node.value === 'string' ? node.value
    : node?.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked : null;
  if (typeof value !== 'string' || value.length > MAX_LITERAL) unsupported(node, 'Use a bounded literal string or a supported scoped parameter.');
  if (secretValue.test(value)) privateValue(node);
  return value;
}

function typedValue(node, state, { text = false, parameter = false, regex = false } = {}) {
  if (node?.type === 'MemberExpression' && node.computed && !node.optional && node.object?.name === 'params' && parameter) {
    const key = string(node.property);
    if (!/^[tsr]\./.test(key) || normalizeParameterKey(key, 't') !== key) unsupported(node, 'Use an exact scoped parameter such as params["t.name"].');
    state.parameters.add(key);
    return { code: `params[${quote(key)}]`, label: `@${key}`, parameter: true };
  }
  if (regex && node?.regex && node.regex.pattern.length <= 500 && /^[dimsuv]*$/.test(node.regex.flags) && !secretValue.test(node.regex.pattern)) {
    return { code: `/${node.regex.pattern}/${node.regex.flags}`, label: 'matching pattern' };
  }
  if (text || node?.type === 'TemplateLiteral' || typeof node?.value === 'string') {
    const value = string(node);
    return { code: quote(value), label: oneLine(value), literal: value };
  }
  if (node?.type === 'Literal' && (typeof node.value === 'boolean' || typeof node.value === 'number' && Number.isFinite(node.value))) {
    return { code: quote(node.value), label: String(node.value), literal: node.value };
  }
  unsupported(node, 'Use a literal supported by this Playwright action or assertion.');
}

function options(node, schema) {
  if (!node) return '';
  if (node.type !== 'ObjectExpression' || node.properties.length > 12) unsupported(node, 'Use a literal object with the supported Playwright options.');
  const seen = new Set();
  const fields = node.properties.map(item => {
    const key = item.key?.name ?? item.key?.value;
    if (item.type !== 'Property' || item.kind !== 'init' || item.computed || item.shorthand || item.method
      || !Object.hasOwn(schema, key) || seen.has(key)) unsupported(item, 'This Playwright option cannot be imported.');
    seen.add(key);
    return `${quote(key)}: ${schema[key](item.value)}`;
  });
  return `{ ${fields.join(', ')} }`;
}

function bool(node) {
  if (node?.type !== 'Literal' || typeof node.value !== 'boolean') unsupported(node, 'Use a literal boolean Playwright option.');
  return String(node.value);
}

function number(min, max) {
  return node => {
    if (node?.type !== 'Literal' || typeof node.value !== 'number' || !Number.isFinite(node.value) || node.value < min || node.value > max) unsupported(node, 'The numeric Playwright option is outside the supported range.');
    return String(node.value);
  };
}

function choice(...values) {
  return node => {
    const value = string(node);
    if (!values.includes(value)) unsupported(node, 'This Playwright option value cannot be imported.');
    return quote(value);
  };
}

function list(node, decode) {
  if (node?.type !== 'ArrayExpression' || node.elements.length > 50 || node.elements.some(element => !element)) unsupported(node, 'Use a bounded list of literal values.');
  return `[${node.elements.map(decode).join(', ')}]`;
}

const timeout = number(1, 120_000);
const coordinate = number(0, 100_000);
const actionRuntime = { timeout };
const pointerOptions = { ...actionRuntime, scroll:choice('auto','none'),
  position: node => options(node, { x: coordinate, y: coordinate }) };
const modifiers = node => list(node, choice('Alt', 'Control', 'ControlOrMeta', 'Meta', 'Shift'));
const clickOptions = { ...pointerOptions, button:choice('left','right','middle'), delay:number(0,10_000), modifiers };
const navigationOptions = { ...actionRuntime, waitUntil: choice('commit', 'domcontentloaded', 'load', 'networkidle') };
const locatorActions = new Map([
  ['click', { verb:'Click', options:{ ...clickOptions, clickCount:number(1,3) } }], ['dblclick', { verb:'Double-click', options:clickOptions }],
  ['hover', { verb:'Hover over', options:{ ...pointerOptions, modifiers } }],
  ['check', { verb:'Check', options:pointerOptions }], ['uncheck', { verb:'Uncheck', options:pointerOptions }], ['clear', { verb:'Clear' }],
  ['fill', { verb: 'Fill', value: 'text' }], ['press', { verb: 'Press a key on', value: 'text' }],
  ['pressSequentially', { verb: 'Type into', value: 'text', options: { ...actionRuntime, delay: clickOptions.delay } }],
  ['selectOption', { verb: 'Select an option in', value: 'selection' }],
  ['setInputFiles', { verb: 'Upload a file to', value: 'upload' }],
  ['waitFor', { verb: 'Wait for', options: { ...actionRuntime, state: choice('attached', 'detached', 'visible', 'hidden') } }]
]);
const assertions = new Map([
  ...Object.entries({ toBeVisible: 'visible', toBeHidden: 'hidden', toBeChecked: 'checked', toBeEnabled: 'enabled', toBeDisabled: 'disabled',
    toBeEditable: 'editable', toBeEmpty: 'empty', toBeAttached: 'attached', toBeFocused: 'focused' }).map(([method, label]) => [method, { label }]),
  ['toHaveText', { label: 'has exact text', value: 'text' }], ['toContainText', { label: 'contains text', value: 'text' }],
  ['toHaveValue', { label: 'has the value', value: 'text' }], ['toHaveCount', { label: 'has the count', value: 'count' }],
  ['toHaveAttribute', { label: 'has the attribute', value: 'attribute' }],
  ['toHaveURL', { label: 'has the URL', value: 'url', page: true }], ['toHaveTitle', { label: 'has the title', value: 'text', page: true }]
]);
const semanticLocator = new Map([
  ['getByText', 'Text'], ['getByLabel', 'Field'], ['getByPlaceholder', 'Placeholder'], ['getByTestId', 'Test ID'],
  ['getByTitle', 'Title'], ['getByAltText', 'Alt text']
]);

function locatorShape(source) {
  const expression=parse(source,{ecmaVersion:'latest'}).body[0]?.expression;
  return JSON.stringify(expression,(key,value)=>{
    if (['start','end','raw'].includes(key)) return undefined;
    if (key==='properties') return [...value].sort((left,right)=>String(left.key?.name ?? left.key?.value).localeCompare(String(right.key?.name ?? right.key?.value)));
    return value;
  });
}

function locator(node, state, depth = 0) {
  if (depth > 10) unsupported(node, 'A Codegen locator chain contains too many nested scopes.');
  if (node?.type === 'Identifier') {
    const existing = state.pages.get(node.name) || state.locators.get(node.name);
    if (existing && state.closedPages.has(existing.page)) unsupported(node,'This recorded popup has already closed. Use the still-open page for subsequent instructions.');
    if (existing) return existing;
  }
  const target = call(node), method = property(target?.callee);
  if (!target || !method) unsupported(node, 'Use a recorded locator rooted in this test page or its captured popup.');
  const owner = locator(target.callee.object, state, depth + 1);
  const [first, second] = target.arguments;
  const count = (min, max = min) => {
    if (target.arguments.length < min || target.arguments.length > max) unsupported(target, 'This locator has unsupported arguments.');
  };
  const append = (kind, args, label) => {
    const code = `${owner.code}.${method}(${args.filter(Boolean).join(', ')})`;
    if (code.length>MAX_LOCATOR) unsupported(node,'A recorded locator is too long after resolving its scopes and aliases.');
    return { kind, code, label:[owner.kind==='page' && owner.code==='page' ? '' : owner.label,label].filter(Boolean).join(' → '), page:owner.page };
  };
  const text = (value, regex = true) => typedValue(value, state, { text: true, regex });
  const tryLocator = value => {
    const nested = locator(value, state, depth + 1);
    if (nested.kind !== 'locator' || nested.page !== owner.page) unsupported(value, 'Nested locators must belong to the same captured page.');
    return nested.code;
  };
  const filter = { hasText: value => text(value).code, hasNotText: value => text(value).code, has: tryLocator, hasNot: tryLocator, visible: bool };
  if (['locator', 'frameLocator'].includes(method)) {
    count(1, method === 'locator' ? 2 : 1);
    const selector = text(first, false);
    return append(method === 'locator' ? 'locator' : 'frame', [selector.code, options(second, filter)], method === 'locator' ? selector.label : `Frame ${selector.label}`);
  }
  if (method === 'contentFrame' && owner.kind === 'locator') {
    count(0);
    return append('frame', [], 'Frame content');
  }
  if (method === 'getByRole') {
    count(1, 2);
    const role = text(first, false);
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(role.literal)) unsupported(first,'Use a literal Playwright accessibility role.');
    const roleOptions = options(second, { name: value => text(value).code, exact: bool, checked: bool, disabled: bool,
      expanded: bool, includeHidden: bool, pressed: bool, selected: bool, level: number(1, 10) });
    const name = second?.properties.find(item => (item.key?.name ?? item.key?.value) === 'name')?.value;
    return append('locator', [role.code, roleOptions], [name ? text(name).label : '', role.label].filter(Boolean).join(' '));
  }
  if (semanticLocator.has(method)) {
    count(1, method === 'getByTestId' ? 1 : 2);
    const value = text(first);
    return append('locator', [value.code, options(second, { exact: bool })], `${semanticLocator.get(method)} ${value.label}`);
  }
  if (owner.kind === 'locator') {
    if (method === 'filter') { count(1); return append('locator', [options(first, filter)], 'filtered target'); }
    if (['first', 'last'].includes(method)) { count(0); return append('locator', [], `${method} match`); }
    if (method === 'nth') { count(1); return append('locator', [number(0, 2_000)(first)], `match ${first.value + 1}`); }
    if (['and', 'or'].includes(method)) { count(1); return append('locator', [tryLocator(first)], `${method} scoped target`); }
  }
  unsupported(target, 'This locator method is outside the supported Codegen subset.');
}

function authUrlInput(url) {
  if (safeRecorderStartUrl(url.href) !== url.href) return true;
  const fragment = url.hash.slice(1).split('?');
  const query = [...url.searchParams, ...new URLSearchParams(fragment.at(-1))];
  const callback = /(?:^|\/)(?:oauth2?|oidc|saml|auth|callback|signin-oidc)(?:\/|$)/i.test(url.pathname)
    || /^\/?(?:oauth2?|oidc|saml|auth|callback|signin-oidc)(?:\/|$)/i.test(fragment[0]);
  return query.some(([key, value]) => value && (/^(?:samlresponse|code_verifier|oauth_verifier|client_assertion)$/i.test(key)
    || /^code$/i.test(key) && (callback || query.some(([parameter])=>/^(?:state|client_id|session_state)$/i.test(parameter)))));
}

function navigation(node, state, { regex = false, target, checksUrl = false } = {}) {
  const value = typedValue(node, state, { text: true, parameter: true, regex });
  if (node?.regex && /(?:token|password|secret|samlresponse|code_verifier)=[\w-]{3,}/i.test(node.regex.pattern)) privateValue(node);
  if (value.parameter || node?.regex) return value;
  const path = value.literal;
  const origin=state.origins.get(target.page);
  let url;
  try { url = new URL(path, origin || 'https://codegen.invalid'); } catch { unsupported(node, 'Use a valid HTTP URL or rooted application path.'); }
  const absolute = /^https?:\/\//i.test(path);
  if ((!absolute && !/^\/(?!\/)/.test(path)) || !/^https?:$/.test(url.protocol) || /[\\\u0000-\u001f\u007f]/.test(path)) {
    unsupported(node, 'Use an HTTP URL or a rooted path in the reviewed Test Environment.');
  }
  if (authUrlInput(url)) privateValue(node);
  if (!absolute && !origin && checksUrl) unsupported(node,'Use an absolute URL, a scoped full URL, or a regular expression for a URL check before an absolute navigation on this page.');
  if (!absolute && !origin) state.requiresBaseUrl=true;
  return { ...value, absolute, origin:url.origin, code: !absolute && origin ? quote(url.href) : value.code };
}

function writesText(key) {
  const parts=key.split('+');
  if (parts.slice(0,-1).some(modifier=>/^(?:Control|ControlOrMeta|Meta|Alt)$/i.test(modifier))) return false;
  const unit=key==='+' || key.endsWith('++') ? '+' : parts.at(-1);
  return Array.from(unit).length===1 || /^(?:Key[A-Z]|Digit\d|Numpad\d)$/i.test(unit);
}

function selection(node, state) {
  const decode = item => item?.type === 'ObjectExpression'
    ? options(item, { value: field => typedValue(field, state, { text: true, parameter: true }).code,
      label: field => typedValue(field, state, { text: true, parameter: true }).code, index: number(0, 2_000) })
    : typedValue(item, state, { text: true, parameter: true }).code;
  return node?.type === 'ArrayExpression' ? list(node, decode) : decode(node);
}

function actionFrom(node, statement, state) {
  const method = property(node.callee);
  if (!method) unsupported(statement, 'Await a supported Playwright page or locator action.');
  const target = locator(node.callee.object, state);
  const [first, second] = node.arguments;
  let args, action, startsAt;
  if (target.kind === 'page' && (method === 'goto' || method === 'waitForURL')) {
    if (node.arguments.length < 1 || node.arguments.length > 2) unsupported(node);
    const address = navigation(first, state, { regex: method === 'waitForURL', target, checksUrl:method==='waitForURL' });
    args = [address.code, options(second, navigationOptions)];
    action = `${method === 'goto' ? 'Open' : 'Wait for URL'} ${address.label}`;
    if (method==='goto' && address.absolute) {
      state.origins.set(target.page,address.origin);
      if (target.code==='page') startsAt=address.literal;
    } else if (method==='goto' && address.parameter) state.origins.delete(target.page);
  } else if (target.kind === 'page' && method === 'close' && target.code !== 'page' && !node.arguments.length) {
    args = [];
    action = `Close ${target.label}`;
  } else {
    const actionType = locatorActions.get(method);
    if (target.kind !== 'locator' || !actionType) unsupported(node, 'This page or locator action has no supported Codegen translation.');
    const valueCount = actionType.value ? 1 : 0;
    if (node.arguments.length < valueCount || node.arguments.length > valueCount + 1) unsupported(node);
    const option = options(node.arguments[valueCount], actionType.options || actionRuntime);
    let value;
    if (actionType.value === 'selection') {
      const parameter = first?.type === 'MemberExpression';
      if (privateTarget.test(target.code) && !parameter) privateValue(first);
      value = { code: selection(first, state) };
    } else if (actionType.value) {
      value = typedValue(first, state, { text: true, parameter: true });
      if (!value.parameter && (actionType.value==='upload' || value.literal && privateTarget.test(target.code)
        && (method!=='press' || writesText(value.literal)))) privateValue(first);
    }
    args = [value?.code, option];
    action = `${actionType.verb} ${target.label}`;
    if (method === 'press' && value?.label) action += ` with ${value.label}`;
  }
  return { call: `${target.code}.${method}(${args.filter(Boolean).join(', ')})`, action, target, startsAt, method };
}

function assertionFrom(node, state) {
  const matcher = property(node.callee);
  let expectation = node.callee.object;
  const negated = property(expectation)==='not';
  if (negated) expectation = expectation.object;
  if (!state.expectName || !call(expectation) || expectation.callee?.type!=='Identifier' || expectation.callee.name!==state.expectName) return null;
  if (['toMatchAriaSnapshot','toMatchSnapshot','toHaveScreenshot'].includes(matcher)) {
    unsupported(node,'Snapshot assertions require the Playwright Test runner’s snapshot context. Replace this assertion with explicit element checks before importing.');
  }
  const kind = assertions.get(matcher);
  if (!kind || expectation.arguments.length !== 1) unsupported(node, 'This assertion is outside the supported Codegen subset.');
  const target = locator(expectation.arguments[0], state);
  if (target.kind !== (kind.page ? 'page' : 'locator')) unsupported(node, 'The assertion needs the corresponding recorded page or element locator.');
  const valueCount = kind.value === 'attribute' ? (node.arguments[1] && node.arguments[1].type!=='ObjectExpression' ? 2 : 1) : kind.value ? 1 : 0;
  if (kind.value && !valueCount || node.arguments.length < valueCount || node.arguments.length > valueCount + 1) unsupported(node);
  const [first, second] = node.arguments;
  const args = [];
  let detail = '';
  if (kind.value === 'count') { detail=number(0, 10_000)(first); args.push(detail); }
  else if (kind.value === 'url') {
    const address=navigation(first, state, {regex:true,target,checksUrl:true});
    args.push(address.code); detail=address.label;
  }
  else if (kind.value === 'attribute') {
    const attribute=string(first);
    args.push(quote(attribute)); detail=oneLine(attribute);
    if (valueCount>1) {
      const value=typedValue(second, state, {text:true,regex:true,parameter:true});
      if (!value.parameter && (value.literal || second.regex) && (privateTarget.test(attribute) || attribute==='value' && privateTarget.test(target.code))) privateValue(second);
      args.push(value.code); detail=`${detail} ${value.label}`;
    }
  } else if (kind.value) {
    const value = typedValue(first, state, { text: true, regex: true, parameter: true });
    if (matcher==='toHaveValue' && !value.parameter && (value.literal || first.regex) && privateTarget.test(target.code)) privateValue(first);
    args.push(value.code);
    detail=value.label || 'empty text';
  }
  const matcherOptions={ ...actionRuntime, ...(matcher==='toHaveText' || matcher==='toContainText' ? { ignoreCase:bool,useInnerText:bool } : {}) };
  const option = options(node.arguments[valueCount], matcherOptions);
  if (option) args.push(option);
  const condition = kind.value ? kind.label : `is ${kind.label}`;
  const expression = negated ? condition.replace(/^has\b/,'does not have').replace(/^contains\b/,'does not contain').replace(/^is\b/,'is not') : condition;
  const expected=`${target.label} ${expression}${detail ? ` ${detail}` : ''}`;
  return { call: `expect(${target.code})${negated ? '.not' : ''}.${matcher}(${args.join(', ')})`, action: `Verify ${expected}`, expected,
    target, assertion: true };
}

function oneDeclaration(statement) {
  if (statement.type === 'VariableDeclaration' && statement.kind === 'const' && statement.declarations.length === 1) {
    const declaration = statement.declarations[0];
    if (declaration.id.type === 'Identifier') return declaration;
  }
  return null;
}

const page = (code, label) => ({ kind:'page', code, label, page:code });

function testBody(program) {
  const [first, ...rest] = program.body.filter(statement=>statement.type!=='EmptyStatement');
  if (first?.type !== 'ImportDeclaration') return { body:program.body, mainPage:'page', expectName:'expect', title:'' };
  if (first.source.value!=='@playwright/test' || !first.specifiers.length || first.specifiers.some(specifier=>specifier.type!=='ImportSpecifier' || !['test','expect'].includes(specifier.imported.name))) {
    unsupported(first, 'Select the Playwright Test Runner output with test and expect imported from @playwright/test.');
  }
  const aliases=new Map(first.specifiers.map(specifier=>[specifier.imported.name,specifier.local.name]));
  const [wrapper]=rest;
  if (rest.length!==1 || wrapper.type!=='ExpressionStatement' || call(wrapper.expression)?.callee?.name!==aliases.get('test')) {
    unsupported(wrapper || first, 'Import one Playwright Test case. Configure hooks, emulation and runner settings separately.');
  }
  const [testName,callback]=wrapper.expression.arguments;
  if (wrapper.expression.arguments.length!==2 || !['FunctionExpression','ArrowFunctionExpression'].includes(callback?.type) || !callback.async
    || callback.generator || callback.params.length!==1 || callback.params[0].type!=='ObjectPattern' || callback.body.type!=='BlockStatement') {
    unsupported(wrapper, 'Use one async Playwright Test wrapper with its page fixture.');
  }
  const fixtures=callback.params[0].properties;
  if (fixtures.length!==1 || fixtures[0].type!=='Property' || fixtures[0].computed || fixtures[0].key?.name!=='page' || fixtures[0].value?.type!=='Identifier') {
    unsupported(callback, 'Codegen import supports the Playwright page fixture. Configure other fixtures separately.');
  }
  const mainPage=fixtures[0].value.name, expectName=aliases.get('expect');
  if (mainPage==='params' || expectName===mainPage || expectName==='params') unsupported(callback,'Use distinct fixture and assertion bindings and reserve params for scoped test inputs.');
  return { body:callback.body.body, mainPage, expectName, title:oneLine(string(testName)) };
}

function compilePlaywrightCodegen(source) {
  const base = { ready:false, title:'', sections:[], diagnostics:[], required_parameters:[], repository_candidates:[], operation_count:0, action_count:0, assertion_count:0, requires_base_url:false };
  try {
    if (typeof source!=='string' || !source.trim() || Buffer.byteLength(source)>MAX_SOURCE) {
      throw new CodegenDiagnostic(null,'CODEGEN_SOURCE_LIMIT','Paste one nonempty Playwright recording of less than 64 KB.');
    }
    let program;
    try { program=parse(source,{ecmaVersion:'latest',sourceType:'module',locations:true,allowAwaitOutsideFunction:true}); }
    catch (error) { throw new CodegenDiagnostic(error,'CODEGEN_SYNTAX','Use the JavaScript syntax emitted by the Playwright Test Runner Codegen target.'); }
    const entry=testBody(program);
    const state={ pages:new Map([[entry.mainPage,page('page','Current page')]]), origins:new Map(), closedPages:new Set(),
      locators:new Map(), expectName:entry.expectName, parameters:new Set(), requiresBaseUrl:false };
    const chunks=[];
    const operations=[];
    const repository=new Map();
    const statements=entry.body.filter(statement=>statement.type!=='EmptyStatement');
    if (statements.length>MAX_OPERATIONS*3) unsupported(statements[MAX_OPERATIONS*3],'Import a recording with at most 150 browser actions and assertions.');
    let popupChunk;
    let compiledBytes=0;
    const remember = (statement, last, item, sourceCode) => {
      operations.push(item);
      if (operations.length>MAX_OPERATIONS) unsupported(statement,'Import a recording with at most 150 browser actions and assertions.');
      compiledBytes+=Buffer.byteLength(sourceCode);
      if (compiledBytes>MAX_SOURCE*2) unsupported(statement,'The expanded recording exceeds the import size. Split the recording into shorter cases.');
      const section={ start:statement.loc.start.line, end:last.loc.end.line, items:[item], source:[sourceCode] };
      const target=item.target;
      if (target?.kind==='locator' && target.page==='page' && !repository.has(target.code)) {
        const compiled=recordedLocatorSource(target.code);
        // The repository's existing semantic defaults are different from
        // native Codegen. Suggest only locators it can represent verbatim.
        if (compiled && locatorShape(compiled)===locatorShape(target.code)) repository.set(target.code,{locator:target.code,label:target.label,source_line:statement.loc.start.line});
      }
      if (popupChunk) {
        popupChunk.items.push(item); popupChunk.source.push(sourceCode); popupChunk.end=section.end;
      } else {
        if (chunks.length>=MAX_SECTIONS) unsupported(statement,'Import at most 100 independently editable sections, or split the recording into cases.');
        chunks.push(section);
      }
      return section;
    };
    for (let index=0;index<statements.length;index++) {
      const statement=statements[index], declaration=oneDeclaration(statement);
      if (declaration) {
        if (['params',state.expectName].includes(declaration.id.name)) unsupported(declaration,'Reserve params and the Playwright assertion binding for the runtime.');
        const initial=call(declaration.init);
        if (property(initial?.callee)==='waitForEvent') {
          const triggerStatement=statements[index+1], joined=statements[index+2];
          const triggerNode=awaited(triggerStatement), alias=joined && oneDeclaration(joined);
          if (initial.arguments.length!==1 || string(initial.arguments[0])!=='popup' || !triggerNode
            || !alias || ['params',state.expectName].includes(alias.id.name) || alias.init?.type!=='AwaitExpression' || alias.init.argument?.name!==declaration.id.name) {
            unsupported(statement,'A popup needs Codegen’s waitForEvent("popup"), one recorded action, and its matching awaited page.');
          }
          const opener=locator(initial.callee.object,state), trigger=actionFrom(triggerNode,triggerStatement,state);
          if (opener.kind!=='page' || opener.page!==trigger.target.page || !['click','dblclick','press'].includes(trigger.method)
            || state.pages.has(alias.id.name) || state.locators.has(alias.id.name)) {
            unsupported(statement,'A captured popup must be opened by the corresponding action on its own page.');
          }
          const popupName=`popup${state.pages.size}`;
          const popup=page(popupName,`Popup ${state.pages.size}`);
          state.pages.set(alias.id.name,popup);
          const sourceCode=`const [${popupName}] = await Promise.all([\n  ${opener.code}.waitForEvent("popup"),\n  ${trigger.call}\n]);`;
          const section=remember(statement,joined,{...trigger,action:`${trigger.action} and open ${popup.label}`},sourceCode);
          popupChunk ||= section;
          index+=2;
          continue;
        }
        const alias=locator(declaration.init,state);
        if (alias.kind==='page' || state.pages.has(declaration.id.name) || state.locators.has(declaration.id.name)) unsupported(statement,'Only a unique recorded locator may be assigned to a reusable constant.');
        state.locators.set(declaration.id.name,alias);
        continue;
      }
      const candidate=awaited(statement);
      if (!candidate) unsupported(statement,'Import awaited Codegen actions and assertions. Hooks, dialogs, downloads and arbitrary JavaScript require an explicit implementation.');
      const item=assertionFrom(candidate,state) || actionFrom(candidate,statement,state);
      remember(statement,statement,item,`await ${item.call};`);
      if (item.method==='close') {
        state.closedPages.add(item.target.page);
        if (state.closedPages.size===state.pages.size-1) popupChunk=undefined;
      }
    }
    if (!operations.length) unsupported(program,'This source contains no supported browser actions or assertions.');
    const sections=chunks.map((chunk,index)=>{
      const expected=chunk.items.filter(item=>item.expected).map(item=>item.expected);
      return { step_type:'web', step_order:index+1, action:chunk.items[0].action,
        expected_result:expected.join('; '), automation_code:[PARAMETER_EXPRESSIONS_MARKER,...chunk.source].join('\n'),
        source_line:chunk.start, source_end_line:chunk.end, operation_count:chunk.items.length };
    });
    const assertionCount=operations.filter(item=>item.assertion).length;
    return { ...base, ready:true, title:entry.title, sections, repository_candidates:[...repository.values()],
      required_parameters:[...state.parameters].sort(), operation_count:operations.length, action_count:operations.length-assertionCount,
      assertion_count:assertionCount, requires_base_url:state.requiresBaseUrl, ...(operations[0].startsAt ? {start_url:operations[0].startsAt} : {}) };
  } catch (error) {
    if (!(error instanceof CodegenDiagnostic)) throw error;
    return { ...base, diagnostics:[error.diagnostic] };
  }
}

module.exports = { compilePlaywrightCodegen };
