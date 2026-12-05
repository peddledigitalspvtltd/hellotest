const { parse } = require('acorn');
const { parseNativeSourceAliases } = require('./automationUpstreamSourceAliases');

const verbPattern = '(?:double[ -]click|click|tap|open|navigate|visit|expand|submit|choose|select|check|uncheck|fill|type|enter|set|press|hover|drag|upload|verify|assert|confirm|observe|inspect|validate|wait)';
const boundary = new RegExp(`(?:[.;\\n]+\\s*|,\\s*(?:and then|then)\\s+|\\s+(?:and then|then|and)\\s+)(?=${verbPattern}\\b)`, 'gi');
const quotedOrParameter = /@[tsr]\.\[(?:\\.|[^\\\]\r\n])+\]|"(?:[^"\\\r\n]|\\.)*"|“[^”\r\n]*”|(?<![\p{L}\p{N}])'[^'\r\n]*'(?![\p{L}\p{N}])|`[^`\r\n]*`/gu;
const namedAction = /^(?:(?:given|when|then|and|i|the user|user)\s+)*(double[ -]click|click|tap|hover|press|select|choose)\s+(?:(?:on|over)\s+)?(?:the\s+)?(?:"([^"\r\n]+)"|“([^”\r\n]+)”|'([^'\r\n]+)'|`([^`\r\n]+)`|([\p{L}\p{N}][\p{L}\p{N} _-]*?)(?=\s+(?:button|link|tab|menu item|checkbox|radio button|option)\b))(?:\s+(button|link|tab|menu item|checkbox|radio button|option))?(?:\s+(once|twice|thrice|\d+ times))?(?:\s+to\s+[^.;\n]+)?[.!]?$/iu;
const bareAction = /^(?:(?:given|when|then|and|i|the user|user)\s+)*(double[ -]click|click|tap|hover)\s+(?:(?:on|over)\s+)?([\p{L}][\p{L}\p{N}_-]{1,80})(?:\s+(once|twice|thrice|\d+ times))?[.!]?$/iu;
const namedScope = /\s+(?:in|inside|within)\s+(?:the\s+)?(?:"([^"\r\n]+)"|“([^”\r\n]+)”|'([^'\r\n]+)'|`([^`\r\n]+)`)(?:\s+(row|dialog|region|group|form|table|menu))?([.!]?)$/iu;
const roles = { button: 'button', link: 'link', tab: 'tab', 'menu item': 'menuitem', checkbox: 'checkbox', 'radio button': 'radio', option: 'option' };
const normalizeName = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
const method = node => node?.type === 'CallExpression' && !node.optional && node.callee?.type === 'MemberExpression' && !node.callee.optional
  ? node.callee.computed ? node.callee.property?.value : node.callee.property?.name : null;
const literal = node => node?.type === 'Literal' && typeof node.value === 'string' ? node.value
  : node?.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : null;
const expectedTool = { click: 'browser_click', dblclick: 'browser_click', hover: 'browser_hover' };
const ambiguousLabels = new Set(['here', 'there', 'it', 'this', 'that', 'button', 'link', 'control', 'option']);
const choiceRoles = new Set(['button', 'link', 'tab', 'menuitem', 'option', 'combobox', 'checkbox', 'radio']);
const maxAuthoredActions = 20;

function authoredActionClauses(source = '') {
  const text = String(source).replace(/<\/(?:p|div|li)>|<br\s*\/?\s*>/gi, '\n').replace(/<[^>]*>/g, ' ')
    .replace(/&(nbsp|quot|apos|amp|lt|gt|#39);/g, (_, name) => ({ nbsp: ' ', quot: '"', apos: "'", amp: '&', lt: '<', gt: '>', '#39': "'" })[name]);
  const protectedText = text.replace(quotedOrParameter, part => '_'.repeat(part.length));
  const clauses = [];
  let offset = 0;
  for (const delimiter of protectedText.matchAll(boundary)) {
    clauses.push(text.slice(offset, delimiter.index).trim());
    offset = delimiter.index + delimiter[0].length;
  }
  clauses.push(text.slice(offset).trim());
  return clauses.filter(Boolean);
}

/** Recognize only unambiguous manual targets. The full authored text remains
 * available for free-form instructions and application-specific prerequisites. */
function authoredActionRequirements(source) {
  const requirements = [];
  for (const clause of authoredActionClauses(source)) {
    const scope = namedScope.exec(clause);
    const actionText = scope ? clause.slice(0,scope.index) + scope[6] : clause;
    const named = namedAction.exec(actionText), bare = !named && bareAction.exec(actionText);
    if (!named && (!bare || ambiguousLabels.has(bare[2].toLowerCase()))) continue;
    const [, verb, doubleQuoted, curlyQuoted, singleQuoted, backtick, unquoted, role, repeat] = named || [null,bare[1],null,null,null,null,bare[2],null,bare[3]];
    // Select/choose can describe a button press or setting an option. The
    // explicit button noun distinguishes the former before observing a page.
    if (/^(?:select|choose)$/i.test(verb) && role?.toLowerCase() !== 'button') continue;
    const target = normalizeName(doubleQuoted || curlyQuoted || singleQuoted || backtick || unquoted);
    if (!target || target.length > 160 || /@[tsr]\.|\[(?:private|redacted)\b/i.test(target) || verb.toLowerCase() === 'press' && !role) continue;
    const context = scope && { name: normalizeName(scope.slice(1,5).find(value => value !== undefined)), ...(scope[5] ? { role: scope[5].toLowerCase() } : {}) };
    if (context && (!context.name || context.name.length > 160 || /@[tsr]\.|\[(?:private|redacted)\b/i.test(context.name))) continue;
    const action = verb.toLowerCase().startsWith('double') ? 'dblclick' : verb.toLowerCase() === 'hover' ? 'hover' : 'click';
    const repetitions = { once: 1, twice: 2, thrice: 3 }[repeat?.toLowerCase()] || (repeat ? Number.parseInt(repeat, 10) : 1);
    if (!Number.isSafeInteger(repetitions) || repetitions < 1 || requirements.length + repetitions > maxAuthoredActions) {
      throw Object.assign(new Error(`One section can contain up to ${maxAuthoredActions} explicitly named actions, with positive repeat counts. Split the section or correct its repeat count before building.`), {
        code: 'AUTOMATION_UPSTREAM_AUTHORED_ACTION_LIMIT', statusCode: 422, nonRetryable: true, failure_stage: 'context'
      });
    }
    for (let at = 0; at < repetitions; at++) {
      requirements.push({ id: `action-${requirements.length + 1}`, action, target, ...(role ? { role: roles[role.toLowerCase()] } : {}),
        ...(context ? { context } : {}), tool: expectedTool[action], exact_name: !unquoted });
    }
  }
  return requirements;
}

function singlePurposeButtonIntent(source) {
  const actions=authoredActionClauses(source).filter(clause=>
    !/^(?:(?:given|when|then|and|i|the user|user)\s+)*(?:verify|assert|confirm|observe|inspect|validate|wait)\b/i.test(clause));
  if(actions.length!==1||authoredActionRequirements(actions[0]).length)return null;
  const subject=/^(?:(?:given|when|then|and|i|the user|user)\s+)*(?:click|select|choose)\s+(?:on\s+)?(?:the\s+)?(.+)$/iu.exec(actions[0])?.[1];
  if(!subject)return null;
  const unquoted=subject.replace(/^(?:"([^"\r\n]+)"|“([^”\r\n]+)”|'([^'\r\n]+)'|`([^`\r\n]+)`)(?=\s+to\s+)/u,
    (_match,...groups)=>groups.slice(0,4).find(label=>label!==undefined));
  const prose=/^[\p{L}\p{N}].*?\s+to\s+[\p{L}][^\n;]*$/iu.exec(unquoted)?.[0];
  return prose&&!/\bthen\b/i.test(prose)?normalizeName(prose).toLowerCase():null;
}

function uniqueObservedPurposeButton(intent, targets) {
  if(!intent)return null;
  const matches=targets.filter(target=>choiceRoles.has(target.role)&&/^(?:f\d+)?e\d+$/.test(target.ref)
    &&typeof target.name==='string'&&/^[\p{L}\p{N}][\p{L}\p{N} _-]{1,159}$/u.test(target.name)
    &&intent.startsWith(normalizeName(target.name).toLowerCase()+' to '));
  if(matches.length!==1||matches[0].role!=='button')return null;
  return { id:'action-1',action:'click',target:matches[0].name,role:'button',tool:'browser_click',exact_name:true };
}

function targetMatches(required, candidate) {
  const actual = normalizeName(candidate.name);
  return (required.exact_name ? actual === required.target : actual.toLowerCase() === required.target.toLowerCase())
    && (!required.role || candidate.role === required.role)
    && (!required.context || candidate.context?.some(context => normalizeName(context.name) === required.context.name
      && (!required.context.role || context.role === required.context.role)));
}

const nativePointer = (tool, args) => tool === 'browser_click' && (!args.button || args.button === 'left') && !args.modifiers?.length
  ? args.doubleClick ? 'dblclick' : 'click' : tool === 'browser_hover' ? 'hover' : undefined;

function semanticTarget(locator) {
  const name = method(locator), [subject, options] = locator?.arguments || [];
  if (name === 'filter') return semanticTarget(locator.callee.object);
  if (name === 'locator') {
    const selector = /^(?:(button|a\[href\])\s*)?\[aria-label=(?:"([^"\\]+)"|'([^'\\]+)')\]$/.exec(literal(subject) || '');
    return selector && { name: selector[2] || selector[3], role: selector[1] === 'a[href]' ? 'link' : selector[1] };
  }
  if (!['getByRole', 'getByLabel', 'getByText', 'getByTitle'].includes(name) || options?.type !== 'ObjectExpression'
    || options.properties.some(property => property.type !== 'Property' || property.computed || property.kind !== 'init')) return null;
  const fields = new Map(options.properties.map(property => [property.key.name ?? property.key.value, property.value]));
  if (fields.size !== options.properties.length || fields.get('exact')?.type !== 'Literal' || fields.get('exact').value !== true) return null;
  return name === 'getByRole' ? { role: literal(subject), name: literal(fields.get('name')) } : { name: literal(subject) };
}

function locatorRoot(node) {
  if (node?.type === 'Identifier') return node.name === 'page' || node.name === 'playwrightPage';
  return ['locator', 'frameLocator', 'getByRole', 'getByLabel', 'getByText', 'getByTestId', 'getByTitle', 'filter'].includes(method(node))
    && locatorRoot(node.callee.object);
}

function locatorContext(node) {
  const context = [];
  for (let parent = node?.callee?.object; method(parent); parent = parent.callee.object) {
    if (method(parent) === 'filter') continue;
    const subject = semanticTarget(parent);
    if (subject?.name) context.push(subject);
  }
  return context;
}

function sourceActions(source) {
  if (!source || !source.trim()) return [];
  let tree;
  try { tree = parseNativeSourceAliases(source); }
  catch { return []; }
  return tree.body.flatMap(statement => {
    const expression = statement.type === 'ExpressionStatement' ? statement.expression : null;
    const call = expression?.type === 'AwaitExpression' ? expression.argument : null;
    const action = method(call);
    if (!Object.hasOwn(expectedTool, action) || !locatorRoot(call.callee.object)) return [];
    const target = semanticTarget(call.callee.object);
    if (!target) return [];
    // An alternative mouse button or a modifier changes the authored action.
    const options = call.arguments[0];
    if (action !== 'hover' && options && (options.type !== 'ObjectExpression' || options.properties.some(property =>
      property.type !== 'Property' || property.computed || property.kind !== 'init' ||
      (property.key.name ?? property.key.value) === 'button' && literal(property.value) !== 'left' ||
      (property.key.name ?? property.key.value) === 'modifiers' && !(property.value.type === 'ArrayExpression' && !property.value.elements.length)))) return [];
    return [{ action, target: { ...target, context: locatorContext(call.callee.object) } }];
  });
}

function unmatchedAuthoredActions(requirements, receipts) {
  let index = 0;
  for (const receipt of receipts) {
    const required = requirements[index];
    if (!required) break;
    if (receipt.action === required.action && receipt.targets.some(target => targetMatches(required, target))) index++;
  }
  return requirements.slice(index);
}

function nativeAuthoredActionReceipt(tool, args, code, targets) {
  const action = nativePointer(tool, args);
  if (!action) return null;
  // The actual referenced accessibility node takes precedence over any
  // generated locator or human-readable tool-request description.
  const named = targets.filter(target => target.name);
  return { action, targets: named.length ? named : sourceActions(code).filter(item => item.action === action).map(item => item.target) };
}

function dialogRoleLocator(locator, role, name, allowUnnamed = false) {
  if (method(locator) !== 'getByRole' || literal(locator.arguments[0]) !== role || locator.arguments.length > 2) return null;
  const options = locator.arguments[1];
  if (!options) return allowUnnamed ? { exact: false } : null;
  if (options.type !== 'ObjectExpression' || options.properties.some(property =>
    property.type !== 'Property' || property.computed || property.kind !== 'init')) return null;
  const fields = new Map(options.properties.map(property => [property.key.name ?? property.key.value, property.value]));
  if (fields.size !== options.properties.length || [...fields.keys()].some(key => !['name', 'exact'].includes(key))) return null;
  if (fields.has('name') ? literal(fields.get('name')) !== name : !allowUnnamed) return null;
  return { exact: fields.has('name') && fields.get('exact')?.value === true };
}

/** Strengthen a confirmed main-page click only when the unchanged full
 * snapshot proves the acted-on ref is the unique intended dialog control. */
function normalizeConfirmedDialogClick({ required, args, code, observedTargets, fullTargets }) {
  if (required?.context?.role !== 'dialog' || !required.exact_name || !required.role
    || required.action !== nativePointer('browser_click', args) || required.action !== 'click') return code;
  const ref = args.target ?? args.ref;
  if (!/^(?:f\d+)?e\d+$/.test(ref)) return code;
  const current = observedTargets.find(target => target.ref === ref);
  const matches = fullTargets.filter(target => targetMatches(required, target));
  if (!current || current.disabled || current.in_frame || !targetMatches(required, current)
    || matches.length !== 1 || matches[0].ref !== ref || matches[0].disabled || matches[0].in_frame) return code;
  let statements;
  try { statements = parse(code, { ecmaVersion: 'latest', allowAwaitOutsideFunction: true }).body; }
  catch { return code; }
  const expression = statements[0]?.expression;
  const click = expression?.type === 'AwaitExpression' && expression.argument;
  if (statements.length !== 1 || method(click) !== 'click') return code;
  const child = click.callee.object;
  const dialog = child.callee?.object;
  const root = dialog?.callee?.object;
  if (root?.type !== 'Identifier' || root.name !== 'page') return code;
  const observedDialog = dialogRoleLocator(dialog, 'dialog', required.context.name);
  const observedChild = dialogRoleLocator(child, required.role, required.target, true);
  if (!observedDialog || !observedChild || observedDialog.exact && observedChild.exact) return code;
  const roleLocator = (role, name) => `getByRole(${JSON.stringify(role)}, { name: ${JSON.stringify(name)}, exact: true })`;
  return code.slice(0, child.start) + `page.${roleLocator('dialog', required.context.name)}.${roleLocator(required.role, required.target)}` + code.slice(child.end);
}

function conflictingAuthoredTarget(pending, tool, args, observedTargets, fullTargets = []) {
  const required = pending[0], action = nativePointer(tool, args);
  if (!required || !['browser_click','browser_hover'].includes(tool)) return undefined;
  const ref = args.target ?? args.ref;
  const chosen = observedTargets.find(candidate => candidate.ref === ref);
  if (!chosen?.name) return undefined;
  const intended = fullTargets.filter(candidate => targetMatches(required, candidate));
  const mismatch = { required, match: 'different' };
  if (targetMatches(required, chosen)) {
    if (action !== required.action) return mismatch;
    return intended.length > 1 ? { required, match: 'ambiguous' } : undefined;
  }
  if (pending.slice(1).some(later => later.action === action && targetMatches(later, chosen))) return mismatch;
  // Seeing an enabled intended target is sufficient to reject a different
  // control. Only the full inventory establishes page-wide uniqueness.
  return action === required.action && (intended.some(target=>!target.disabled)
    || observedTargets.some(target=>!target.disabled&&targetMatches(required,target))) ? mismatch : undefined;
}

function countAuthoredActionsFromSource(source, requirements) {
  if (!requirements.length) return 0;
  const receipts = sourceActions(source).map(item => ({ action: item.action, targets: [item.target] }));
  return requirements.length - unmatchedAuthoredActions(requirements, receipts).length;
}

function assertAuthoredActionSource(source, requirements, retainedSource = '') {
  if (!requirements.length) return;
  const receipts = sourceActions(source).slice(sourceActions(retainedSource).length).map(item => ({ action: item.action, targets: [item.target] }));
  const missing = unmatchedAuthoredActions(requirements, receipts);
  if (!missing.length) return;
  const description = missing.map(item => `${item.id}: ${item.action} the ${JSON.stringify(item.target)}${item.role ? ` ${item.role}` : ''}${item.context ? ' in '+JSON.stringify(item.context.name) : ''}`).join(', ');
  throw Object.assign(new Error(`The executable draft does not establish these ordered authored actions: ${description}. Use an exact observed locator and an awaited native action for each target.`), {
    code: 'AUTOMATION_UPSTREAM_AUTHORED_ACTION_SOURCE_INCOMPLETE', statusCode: 422, nonRetryable: true,
    validation_errors: missing.map(item => ({ path: `/action/${item.id}`, keyword: 'authored_action', message: 'Include an awaited action against the exact named control in the authored order.' }))
  });
}

module.exports = { authoredActionClauses, authoredActionRequirements, singlePurposeButtonIntent, uniqueObservedPurposeButton,
  targetMatches, unmatchedAuthoredActions, nativeAuthoredActionReceipt, normalizeConfirmedDialogClick, conflictingAuthoredTarget,
  countAuthoredActionsFromSource, assertAuthoredActionSource };
