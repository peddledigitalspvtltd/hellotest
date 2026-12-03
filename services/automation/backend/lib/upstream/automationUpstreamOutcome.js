const { parameterTemplateParts } = require('../parameters/automationParameterTemplates');
const { normalizeParameterKey } = require('@hellotest/platform/backend/src/utils/stepParameterResolution');
const { parseNativeSourceAliases, nativeActionMethods } = require('./automationUpstreamSourceAliases');

const roles = {
  button: ['button'], link: ['link'], checkbox: ['checkbox', 'switch'], 'radio button': ['radio'],
  radio: ['radio'], textbox: ['textbox', 'searchbox'], input: ['textbox', 'searchbox', 'combobox', 'spinbutton'],
  'input field': ['textbox', 'searchbox', 'combobox', 'spinbutton']
};
const matchers = {
  visible: ['toBeVisible', '!toBeHidden'], hidden: ['toBeHidden', '!toBeVisible'],
  enabled: ['toBeEnabled', '!toBeDisabled'], disabled: ['toBeDisabled', '!toBeEnabled'],
  checked: ['toBeChecked'], unchecked: ['!toBeChecked'], editable: ['toBeEditable'],
  focused: ['toBeFocused'], 'not editable': ['!toBeEditable'], 'not focused': ['!toBeFocused'],
  'exact value': ['toHaveValue'], 'exact text': ['toHaveText'], 'exact URL': ['toHaveURL']
};
const negativeStates = { visible: 'hidden', hidden: 'visible', enabled: 'disabled', disabled: 'enabled', checked: 'unchecked' };
const namedControl = /^(?:the\s+)?(?:["“'`]([^"”'`\r\n]{1,100})["”'`]|([\p{L}\p{N}][\p{L}\p{N} _-]{0,99}?))\s+(input field|radio button|button|link|checkbox|radio|textbox|input|field|control)\s+(.+)$/iu;
const navigationActions = new Set([...nativeActionMethods, 'reload', 'goForward', 'dragAndDrop', 'setInputFiles', 'scrollIntoViewIfNeeded']);
const locatorSteps = new Set(['locator', 'frameLocator', 'getByRole', 'getByLabel', 'getByText', 'getByTestId', 'filter']);
const member = node => node?.type === 'MemberExpression' && !node.optional ? node.computed ? node.property?.value : node.property?.name : null;
const callMethod = node => node?.type === 'CallExpression' && !node.optional ? member(node.callee) : null;
const isPage = node => node?.type === 'Identifier' && ['page', 'playwrightPage'].includes(node.name);
const quoted = node => node?.type === 'Literal' && typeof node.value === 'string' ? node.value
  : node?.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked : null;
const nameKey = value => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
const optionName = node => node?.computed ? undefined : node?.key?.name ?? node?.key?.value;
const authoredText = value => String(value || '')
  .replace(/<\/(?:p|div|li)>|<br\s*\/?\s*>/gi, '\n')
  .replace(/<\/?(?:p|div|li|ul|ol|strong|b|em|span)\b[^>]*>/gi, '')
  .replace(/&(nbsp|quot|apos|amp|lt|gt|#39);/g, (_, entity) => ({ nbsp: ' ', quot: '"', apos: "'", '#39': "'", amp: '&', lt: '<', gt: '>' })[entity]);

function authoredValue(value, url = false) {
  const text = value.trim();
  const literal = /^(?:"([^"\r\n]*)"|'([^'\r\n]*)'|“([^”\r\n]*)”|`([^`\r\n]*)`)$/.exec(text);
  const string = literal ? literal.slice(1).find(part => part !== undefined) : url ? text : null;
  const reference = parameterTemplateParts(string ?? text);
  if (reference?.length === 1 && reference[0].key) return { parameter: reference[0].key };
  if (string === null || /\[(?:private|redacted)\b/i.test(string)) return null;
  if (!url) return { literal: string };
  try {
    const expected = new URL(string);
    return ['http:', 'https:'].includes(expected.protocol) && !expected.username && !expected.password ? { literal: expected.href } : null;
  } catch { return null; }
}

function stateRequirement(clause) {
  const state = /^(?:(?:is|are|must be|should be|shall be)\s+)?(not\s+)?(visible|hidden|enabled|disabled|checked|unchecked|editable|focused)$/i.exec(clause.trim());
  if (state) return state[1] ? negativeStates[state[2].toLowerCase()] || `not ${state[2].toLowerCase()}` : state[2].toLowerCase();
  if (/^(?:(?:has|receives|retains|should have|must have)\s+)?(?:active |keyboard )?focus$/i.test(clause.trim())) return 'focused';
  return null;
}

function outcomeClauses(text) {
  const separators = /@[tsr]\.\[(?:\\.|[^\\\]\r\n])+\]|"[^"\r\n]*"|'[^'\r\n]*'|“[^”\r\n]*”|`[^`\r\n]*`|[;\r\n]|\.\s+(?=(?:The|Current|Final|Page|URL)\b)/gi;
  const clauses = [];
  let start = 0;
  for (const token of text.matchAll(separators)) {
    if (!/^[;.\r\n]/.test(token[0])) continue;
    clauses.push(text.slice(start, token.index));
    start = token.index + token[0].length;
  }
  clauses.push(text.slice(start));
  return clauses;
}

/** Pin only explicit, unambiguous outcomes that can be checked mechanically.
 * The full authored expectation remains available for all other outcomes. */
function authoredOutcomeRequirements(step = {}) {
  const text = authoredText(step.expected_result);
  const choiceAction = /^(?:(?:given|when|and|i|the user|user)\s+)*(?:check|uncheck)\s+(?:the\s+)?([^\r\n;]{1,100}?)\s+(checkbox|radio button)[.!]?$/i.exec(authoredText(step.action).trim());
  const requirements = [];
  for (const raw of outcomeClauses(text)) {
    const clause = raw.trim().replace(/\s*[.!]$/, '');
    const url = /^(?:the\s+)?(?:(?:current|final|page)\s+)?url\s+(?:equals|must equal|is exactly|should be exactly)\s+(.+)$/i.exec(clause);
    const expectedUrl = url && authoredValue(url[1], true);
    if (expectedUrl) { requirements.push({ kind: 'exact URL', expected: expectedUrl }); continue; }
    const control = namedControl.exec(clause);
    const value = /^(?:the\s+)?([\p{L}\p{N}][\p{L}\p{N} _-]{0,99}?)\s+(?:retains|(?:field )?value (?:is|equals))\s+(.+)$/iu.exec(clause);
    const expectedValue = value && authoredValue(value[2]);
    if (expectedValue) requirements.push({ kind: 'exact value', target: value[1].replace(/\s+(?:input field|input|textbox|field)$/i, ''), expected: expectedValue });
    const businessText = /^(?:the\s+)?(?:(?:current|final)\s+)?((?:[\p{L}\p{N}][\p{L}\p{N} _-]{0,70}\s+)?(?:price|amount|total|status|message))\s+(?:is exactly|should be exactly|must equal|equals|is)\s+(.+)$/iu.exec(clause);
    const expectedText = businessText && authoredValue(businessText[2]);
    if (expectedText) { requirements.push({ kind: 'exact text', target: businessText[1], expected: expectedText }); continue; }
    if (!control) {
      const choice = choiceAction && /^(?:the\s+)?(.+?)\s+(?:is|must be|should be)\s+(not\s+checked|checked|unchecked)$/i.exec(clause);
      const name = choiceAction?.[1].replace(/^["'“`]|["'”`]$/g, '');
      if (choice && nameKey(choice[1]) === nameKey(name)) requirements.push({ kind: choice[2].toLowerCase() === 'checked' ? 'checked' : 'unchecked', target: name, control: choiceAction[2].toLowerCase() });
      continue;
    }
    const [, label, name, type, describedStates] = control;
    if (parameterTemplateParts(label || name)) continue;
    for (const phrase of describedStates.split(/\s+(?:and|,\s*and)\s+|,\s*/i)) {
      const kind = stateRequirement(phrase);
      if (kind && Object.hasOwn(matchers, kind)) requirements.push({ kind, target: label || name, control: type.toLowerCase(), ...(label ? { exact_name: true } : {}) });
    }
  }
  if(requirements.length>20)throw Object.assign(new Error('One section can contain up to 20 explicit browser outcomes. Split the section and preserve all expected results.'),{
    code:'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_LIMIT',statusCode:422,nonRetryable:true,failure_stage:'context'
  });
  return requirements.map((item, index) => ({ id: `outcome-${index + 1}`, ...item, required_matchers: matchers[item.kind] }));
}

function rootedLocator(node) {
  const method = callMethod(node);
  return isPage(node) || locatorSteps.has(method) && rootedLocator(node.callee.object);
}

function exactOptions(node) {
  if (node?.type !== 'ObjectExpression' || node.properties.some(property => property.type !== 'Property' || property.computed || property.kind !== 'init')) return null;
  const options = new Map(node.properties.map(property => [optionName(property), property.value]));
  return options.size === node.properties.length && options.get('exact')?.type === 'Literal' && options.get('exact').value === true ? options : null;
}

function locatorMatches(node, requirement) {
  const method = callMethod(node);
  if (!rootedLocator(node)) return false;
  if (['first', 'last', 'nth', 'filter'].includes(method)) return !['first', 'last', 'nth'].includes(method) && locatorMatches(node.callee.object, requirement);
  const comparison = requirement.exact_name ? value => String(value || '').replace(/\s+/g, ' ').trim() : nameKey;
  const named = value => comparison(value) === comparison(requirement.target);
  const textIdentity = value => requirement.kind==='exact text'&&nameKey(value?.replace(/[-_]/g,' '))===nameKey(requirement.target);
  if (method === 'getByRole') {
    const options = exactOptions(node.arguments[1]);
    const role = quoted(node.arguments[0]), subject = options?.get('name');
    const allowed = roles[requirement.control];
    const textRoles = {status:['status'],message:['alert','status'],'error message':['alert'],'success message':['status']};
    if(requirement.kind==='exact text'&&node.arguments.length===1&&textRoles[nameKey(requirement.target)]?.includes(role))return true;
    return (!allowed || allowed.includes(role)) && named(quoted(subject));
  }
  if (method==='getByTestId') return textIdentity(quoted(node.arguments[0]));
  if (method === 'getByLabel' || ['visible', 'hidden'].includes(requirement.kind) && method === 'getByText') {
    return Boolean(exactOptions(node.arguments[1])) && named(quoted(node.arguments[0]));
  }
  if (method === 'locator') {
    const selector = quoted(node.arguments[0]), identity = /^(?:[a-z][\w-]*)?\[(?:aria-label|name)=["']([^"']+)["']\]$/i.exec(selector);
    if(requirement.kind==='exact text'){
      const id=/^(?:[a-z][\w-]*)?#([a-z][\w-]*)$/i.exec(selector)?.[1];
      const contract=/^(?:[a-z][\w-]*)?\[data-test(?:-?id)?=["']([^"']+)["']\]$/i.exec(selector)?.[1];
      if(textIdentity(id||contract))return true;
    }
    return named(identity?.[1]);
  }
  return false;
}

function exactArgument(node, expected, url) {
  if (expected.parameter) {
    const key = node?.type === 'MemberExpression' && node.computed && !node.optional && node.object?.name === 'params' ? quoted(node.property) : null;
    return key !== null && normalizeParameterKey(key) === expected.parameter;
  }
  const value = quoted(node);
  if (!url) return value === expected.literal;
  try { return value !== null && new URL(value).href === expected.literal; }
  catch { return false; }
}

function sourceCheck(call) {
  let expectCall = call?.callee?.object, negated = false;
  if (member(expectCall) === 'not') { negated = true; expectCall = expectCall.object; }
  if (expectCall?.type !== 'CallExpression' || expectCall.optional || expectCall.callee?.name !== 'expect') return null;
  const matcher = callMethod(call);
  const takesValue = ['toHaveURL', 'toHaveValue', 'toHaveText'].includes(matcher);
  const options = call.arguments[takesValue ? 1 : 0];
  if (call.arguments.length > (takesValue ? 2 : 1) || options && (options.type !== 'ObjectExpression'
    || options.properties.some(property => optionName(property) !== 'timeout'))) return null;
  return { matcher: `${negated ? '!' : ''}${matcher}`, target: expectCall.arguments[0], argument: takesValue ? call.arguments[0] : undefined };
}

function hasTransition(node) {
  if (!node || typeof node !== 'object' || /^(?:Function|ArrowFunction)/.test(node.type || '')) return false;
  if (navigationActions.has(callMethod(node))) return true;
  return Object.values(node).some(child => Array.isArray(child) ? child.some(hasTransition) : hasTransition(child));
}

function missingAuthoredOutcomes(source, requirements) {
  if (!requirements.length) return [];
  const checks = [];
  for (const statement of parseNativeSourceAliases(source).body) {
    if (hasTransition(statement)) checks.length = 0;
    if (statement.type !== 'ExpressionStatement' || statement.expression?.type !== 'AwaitExpression') continue;
    const check = sourceCheck(statement.expression.argument);
    if (check) checks.push(check);
  }
  return requirements.filter(requirement => !checks.some(check => requirement.required_matchers.includes(check.matcher)
    && (requirement.kind === 'exact URL' ? isPage(check.target) : locatorMatches(check.target, requirement))
    && (!requirement.expected || exactArgument(check.argument, requirement.expected, requirement.kind === 'exact URL'))));
}

function assertAuthoredOutcomes(source, requirements) {
  const missing = missingAuthoredOutcomes(source, requirements);
  if (!missing.length) return;
  const additional = missing.map(({ id, kind, target, required_matchers: expected }) => `${id} needs ${expected.join(' or ')} for ${target ? `the authored ${target} control` : kind}`).join('. ');
  throw Object.assign(new Error(`The executable section does not yet cover every recognized authored outcome. ${additional}. Add the precise awaited checks after the final action and retain the authored values, polarity and confirmed browser actions.`), {
    code: 'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE', statusCode: 422, nonRetryable: true,
    publicMessage: 'The generated section is missing one or more checks from its authored expected result. Review the expected-result validation details.',
    validation_errors: missing.map(({ id, kind }) => ({ path: `/expected_result/${id}`, keyword: 'authored_outcome', message: `Include a matching awaited ${kind} assertion after the final action.` }))
  });
}

module.exports = { authoredOutcomeRequirements, missingAuthoredOutcomes, assertAuthoredOutcomes };
