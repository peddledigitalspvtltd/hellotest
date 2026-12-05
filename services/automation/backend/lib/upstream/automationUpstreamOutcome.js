const { parameterTemplateParts } = require('../parameters/automationParameterTemplates');
const { normalizeParameterKey } = require('@hellotest/platform/backend/src/utils/stepParameterResolution');
const { tokenFor } = require('@hellotest/platform/backend/src/utils/parameterNames');
const { parseNativeSourceAliases, nativeActionMethods } = require('./automationUpstreamSourceAliases');
const { authoredActionClauses } = require('./automationUpstreamAuthoredActions');
const { authoredSetFormContract } = require('./automationUpstreamInputWrites');
const { parse } = require('acorn');

const roles = {
  button: ['button'], link: ['link'], checkbox: ['checkbox', 'switch'], 'radio button': ['radio'],
  radio: ['radio'], textbox: ['textbox', 'searchbox'], input: ['textbox', 'searchbox', 'combobox', 'spinbutton'],
  'input field': ['textbox', 'searchbox', 'combobox', 'spinbutton'], combobox: ['combobox'],
  heading: ['heading'], region: ['region'], dialog: ['dialog']
};
const structuralRoles = new Set(['heading', 'region', 'dialog']);
const interactiveRoles = new Set(['button','link','textbox','searchbox','checkbox','switch','radio','combobox','spinbutton','tab','menuitem','option']);
const observedIdentityStates = new Set(['visible','enabled','disabled','checked','unchecked','editable','focused','not editable','not focused']);
const matchers = {
  visible: ['toBeVisible', '!toBeHidden'], hidden: ['toBeHidden', '!toBeVisible', 'toHaveCount(0)'],
  enabled: ['toBeEnabled', '!toBeDisabled'], disabled: ['toBeDisabled', '!toBeEnabled'],
  checked: ['toBeChecked'], unchecked: ['!toBeChecked'], editable: ['toBeEditable'],
  focused: ['toBeFocused'], 'not editable': ['!toBeEditable'], 'not focused': ['!toBeFocused'],
  'exact value': ['toHaveValue'], 'exact text': ['toHaveText'], 'exact URL': ['toHaveURL']
};
const negativeStates = { visible: 'hidden', hidden: 'visible', enabled: 'disabled', disabled: 'enabled', checked: 'unchecked' };
const namedControl = /^(?:the\s+)?(?:["“'`]([^"”'`\r\n]{1,100})["”'`]|([\p{L}\p{N}][\p{L}\p{N} _-]{0,99}?))\s+(input field|radio button|button|link|checkbox|radio|textbox|input|field|control|heading|region|dialog)\s+(.+)$/iu;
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

function literalRoute(value) {
  if (typeof value !== 'string' || /[\s\\]|@[tsr]\./i.test(value)) return null;
  const relative = value.startsWith('/') && !value.startsWith('//');
  if (!relative && !/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value, 'http://qaira.invalid');
    return !url.username && !url.password && { path: url.pathname + url.search + url.hash, origin: relative ? null : url.origin, href: url.href };
  } catch { return null; }
}

function directAuthoredNavigation(action) {
  const text = authoredText(action).trim().replace(/[.!]$/, '');
  const direct = /^(?:(?:given|when|and|i|the user|user)\s+)*(?:open|visit|navigate to|go to)\s+(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s+in\s+a\s+(?:fresh\s+)?signed[- ]out\s+browser\s+session)?$/i.exec(text);
  return direct ? literalRoute(direct[1] || direct[2] || direct[3]) : null;
}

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
  const text = clause.trim().replace(/^(?:must|should|shall)\s+not\s+be\b/i, 'not');
  const state = /^(?:(?:is|are|must be|should be|shall be)\s+)?(not\s+)?(visible|shown|displayed|hidden|enabled|disabled|checked|unchecked|editable|focused)$/i.exec(text);
  if (state) {
    const word = state[2].toLowerCase();
    const kind = ['shown', 'displayed'].includes(word) ? 'visible' : word;
    return state[1] ? negativeStates[kind] || `not ${kind}` : kind;
  }
  if (/^(?:(?:has|receives|retains|should have|must have)\s+)?(?:active |keyboard )?focus$/i.test(clause.trim())) return 'focused';
  return null;
}

function outcomeClauses(text, { commas = false } = {}) {
  const separators = /@[tsr]\.\[(?:\\.|[^\\\]\r\n])+\]|"[^"\r\n]*"|'[^'\r\n]*'|“[^”\r\n]*”|`[^`\r\n]*`|[;\r\n]|\.\s+(?=(?:The|Current|Final|Page|URL)\b)/gi;
  const clauses = [];
  let start = 0;
  for (const token of text.matchAll(commas ? new RegExp(`${separators.source}|,`, separators.flags) : separators)) {
    if (!/^[;,.\r\n]/.test(token[0])) continue;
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
  const route = directAuthoredNavigation(step.action);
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
      const scope = /\s+for\s+(\/\S+)$/.exec(phrase);
      const state = scope && route?.path === scope[1] ? phrase.slice(0, scope.index) : phrase;
      const kind = stateRequirement(state);
      if (kind && Object.hasOwn(matchers, kind)) requirements.push({ kind, target: label || name, control: type.toLowerCase(), ...(label ? { exact_name: true } : {}) });
    }
  }
  if(requirements.length>20)throw Object.assign(new Error('One section can contain up to 20 explicit browser outcomes. Split the section and preserve all expected results.'),{
    code:'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_LIMIT',statusCode:422,nonRetryable:true,failure_stage:'context'
  });
  return requirements.map((item, index) => ({ id: `outcome-${index + 1}`, ...item, required_matchers: matchers[item.kind] }));
}

function bindObservedOutcomeAliases(requirements, targets) {
  return requirements.map(requirement=>{
    if (requirement.exact_name || requirement.expected || !observedIdentityStates.has(requirement.kind) || !requirement.target) return requirement;
    const shorthand=nameKey(requirement.target), allowed=roles[requirement.control];
    const candidates=targets.filter(item=>/^(?:f\d+)?e\d+$/.test(item.ref)&&(allowed?allowed.includes(item.role):interactiveRoles.has(item.role))
      && (nameKey(item.name)===shorthand || nameKey(item.name).startsWith(shorthand+' ')));
    if(candidates.length!==1)return requirement;
    const observed=candidates[0];
    if(observed.in_frame || nameKey(observed.name)===shorthand || /<secret>|\[(?:private|redacted)\b/i.test(observed.name))return requirement;
    const scope=observed.context?.findLast(item=>item.role==='dialog'&&item.name)?.name;
    if(scope&&/<secret>|\[(?:private|redacted)\b/i.test(scope))return requirement;
    return {...requirement,authored_target:requirement.target,target:observed.name,exact_name:true,observed_role:observed.role,
      ...(scope?{observed_dialog:scope}:{})};
  });
}

const signInWord = '(?:sign[ -]?in|log[ -]?in)';
const signInIdentity = '(?:user ?name|email(?: address)?)';
const authFieldRef = /^(?:f\d+)?e\d+$/;
const openingSignIn = new RegExp(`^(?:open|visit|navigate to|go to)\\s+[^;\\r\\n]*?\\b${signInWord}\\s+(?:page|form|screen)[.!]?$`, 'iu');
const signInPresence = new RegExp(`^(?:the\\s+)?${signInWord}\\s+(?:form|page|screen)\\s+(?:is (?:displayed|visible|shown) with|shows|contains|presents)\\s+(${signInIdentity})\\s+and\\s+(password)\\s+(?:inputs|fields|textboxes)\\s+and\\s+(?:a way to submit credentials|a submit control|(?:a|the) ${signInWord} button)[.!]?$`, 'iu');
const credentialAction = new RegExp(`^(?:enter|fill in|type)\\s+(?:the\\s+)?credentials\\s+(?:on|in|into)\\s+(?:the\\s+)?${signInWord}\\s+form\\s*:\\s*(${signInIdentity})\\s*=\\s*(.+?)\\s+and\\s+(password)\\s*=\\s*(.+?)[.!]?$`, 'iu');
const credentialResult = new RegExp(`^(?:the\\s+)?(${signInIdentity})\\s+field\\s+(?:shows|retains|displays)\\s+(.+?)\\s+and\\s+(?:the\\s+)?(password)\\s+field\\s+is\\s+(?:populated|filled|nonempty|non-empty)[.!]?$`, 'iu');

/** Unquoted functional sign-in wording identifies a credential role. Quoted
 * controls and label assertions keep their original authored meaning. */
function signInFormIntent(step) {
  const action = authoredText(step?.action).trim();
  const expectation = authoredText(step?.expected_result).trim();
  const shown = openingSignIn.test(action) && signInPresence.exec(expectation);
  if (shown) return {mode:'open', identity:shown[1], password:shown[2]};
  const entry = credentialAction.exec(action);
  const values = entry && credentialResult.exec(expectation);
  if (!values || nameKey(entry[1]) !== nameKey(values[1])) return null;
  const identity = authoredValue(entry[2])?.parameter;
  const password = authoredValue(entry[4])?.parameter;
  if (!identity || !password || identity === password || identity !== authoredValue(values[2])?.parameter) return null;
  return {mode:'enter', identity:entry[1], password:entry[3], identity_parameter:identity, password_parameter:password};
}

const signInControlKinds = {
  identity: {role:'textbox'},
  password: {role:'textbox'},
  submit: {role:'button'}
};
const loginIdentityName = /^(?:user ?name|email(?: address)?|(?:user ?name or email|email(?: address)? or user ?name))$/i;
const loginSubmitName = /^(?:sign[ -]?in|log[ -]?in)(?: to [\p{L}\p{N}][\p{L}\p{N} &'._-]{0,80})?$/iu;

function sharedAuthScope(controls) {
  const nodes = Object.values(controls);
  const explicit = nodes.map(node=>node.auth_scopes?.findLast(scope=>['form','dialog'].includes(scope.role)));
  if (explicit.some(Boolean)) return explicit.every(scope=>scope && scope.ref===explicit[0]?.ref && scope.role===explicit[0].role);
  const branches = nodes.map(node=>{
    const scopes=node.auth_scopes||[];
    const main=scopes.findLastIndex(scope=>scope.role==='main');
    return main<0?null:{main:scopes[main].ref,children:scopes.slice(main+1)};
  });
  if (branches.some(branch=>!branch || branch.main!==branches[0]?.main)) return false;
  if (branches.every(branch=>!branch.children.length)) return true;
  return branches[0].children.some(scope=>branches.slice(1)
    .every(branch=>branch.children.some(candidate=>candidate.role===scope.role && candidate.ref===scope.ref)));
}

function observedSignInForm(step, targets = []) {
  const intent = signInFormIntent(step);
  if (!intent) return null;
  const identityCandidates = targets.filter(node=>node.role==='textbox' && loginIdentityName.test(nameKey(node.name)));
  const namedIdentities = identityCandidates.filter(node=>nameKey(node.name)===nameKey(intent.identity));
  const identities = namedIdentities.length ? namedIdentities : identityCandidates;
  const passwords = targets.filter(node=>node.role==='textbox' && nameKey(node.name)==='password');
  const submits = targets.filter(node=>node.role==='button' && loginSubmitName.test(nameKey(node.name)));
  if ([identities,passwords,submits].some(matches=>matches.length!==1)) return null;
  const controls = {identity:identities[0], password:passwords[0], submit:submits[0]};
  if (Object.values(controls).some(node=>!authFieldRef.test(node.ref)||node.in_frame)
    || controls.identity.disabled || controls.password.disabled || !sharedAuthScope(controls)) return null;
  // An authored e-mail field requires an observed e-mail-capable identity label.
  if (/^email/i.test(intent.identity) && !/\bemail\b/i.test(controls.identity.name)) return null;
  const form = Object.fromEntries(Object.entries(controls).map(([key,node])=>[key,{...signInControlKinds[key],name:node.name}]));
  const check = (control, matcher, expected) => ({
    id:`sign-in-${control}`,kind:'sign-in control',target:controls[control].name,
    authored_target:intent[control],form,control,required_matchers:[matcher],...(expected?{expected}:{})
  });
  const bindings = intent.mode==='enter'?['identity','password'].map(control=>({
    ref:controls[control].ref, name:controls[control].name, role:controls[control].role, parameter:intent[`${control}_parameter`]
  })):[];
  const outcomes = intent.mode==='open'
    ? ['identity','password','submit'].map(control=>check(control,'toBeVisible'))
    : [check('identity','toHaveValue',{parameter:intent.identity_parameter}),check('password','!toHaveValue',{literal:''})];
  return {mode:intent.mode,controls,bindings,outcomes};
}

function signInControlSource(outcome) {
  const {role}=signInControlKinds[outcome.control];
  const target=JSON.stringify(outcome.target);
  const query=`getByRole(${JSON.stringify(role)}, { name: ${target}, exact: true })`;
  const [matcher]=outcome.required_matchers;
  const method=matcher.startsWith('!')?`not.${matcher.slice(1)}`:matcher;
  const value=outcome.expected?.parameter?`params[${JSON.stringify(outcome.expected.parameter)}]`
    : outcome.expected?JSON.stringify(outcome.expected.literal):'';
  return `await expect(page.${query}).${method}(${value});`;
}

function signInControlMatches(node, requirement) {
  if (!isPage(node?.callee?.object) || node.arguments.length!==2) return false;
  const method=callMethod(node), options=exactOptions(node.arguments[1]);
  return method==='getByRole' && options?.size===2
    && quoted(node.arguments[0])===signInControlKinds[requirement.control].role && quoted(options.get('name'))===requirement.target;
}

function signInSourceUsesUnsupportedControl(source, outcomes) {
  const aliases = new Set(outcomes.filter(outcome=>outcome.authored_target
    && nameKey(outcome.target)!==nameKey(outcome.authored_target)).map(outcome=>nameKey(outcome.authored_target)));
  const liveFields = new Set(outcomes.filter(outcome=>outcome.control!=='submit').map(outcome=>nameKey(outcome.target)));
  if (!aliases.size && !liveFields.size) return false;
  return parseNativeSourceAliases(source).body.some(statement=>{
    const locator=assertionCall(awaitedCall(statement))?.expectCall.arguments[0];
    const method=callMethod(locator);
    const name=method==='getByRole'?optionsLiteralName(locator.arguments[1])
      : ['getByLabel','getByText'].includes(method)?quoted(locator.arguments[0]):null;
    return Boolean(name && (aliases.has(nameKey(name)) || method==='getByLabel' && liveFields.has(nameKey(name))));
  });
}

function optionsLiteralName(node) {
  return node?.type==='ObjectExpression'?quoted(node.properties.find(property=>optionName(property)==='name')?.value):null;
}

/** A native select's option label is distinct from its submitted value. Use
 * the selected option under the same observed control, never bare page text. */
const literalLabelPattern = value => `(?<![\\p{L}\\p{N}_])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`;
function nativeOptionScope(control, nodes) {
  if (control?.role !== 'combobox' || !control.name || control.in_frame) return null;
  const dialog = control.context?.findLast(parent => parent.role === 'dialog' && parent.name)?.name;
  const controls = nodes.filter(node => node.ref && node.role === 'combobox' && node.name === control.name
    && (!dialog || node.context?.some(parent => parent.role === 'dialog' && parent.name === dialog)));
  if (controls.length !== 1 || controls[0].in_frame || !/^(?:f\d+)?e\d+$/.test(controls[0].ref)) return null;
  return { target:control.name, control:'combobox', exact_name:true, ...(dialog?{dialog}:{}), ref:controls[0].ref };
}

function selectedOptionProof(control, nodes, label, scope = nativeOptionScope(control, nodes)) {
  if(!scope)return null;
  const selected = nodes.filter(node => node.role === 'option' && node.choice_owner === scope.ref && node.selected);
  if (selected.length !== 1 || selected[0].name !== label) return null;
  return { id: 'selected-option-label', kind: 'selected option label', ...scope,
    expected: { literal: label }, required_matchers: ['toHaveText'] };
}

/** A visible record summary can author a label as one item in its list of
 * fields. Require the select and the named region to share observed ancestry. */
function selectedOptionRegionScope(control, nodes, expected, label) {
  const regionRef = control.region_refs?.at(-1);
  if (control.role !== 'combobox' || control.in_frame || !control.ref || !regionRef) return null;
  const regions = nodes.filter(node => node.role === 'region' && !node.in_frame);
  const region = regions.find(node => node.ref === regionRef);
  if (!region) return null;
  const listsLabel = name => {
    if (!name || /<secret>|\[(?:private|redacted)\b/i.test(name)) return false;
    const summary = new RegExp(`(?:^|[,;.])\\s*(?:the\\s+)?(?:visible\\s+)?${literalLabelPattern(name)}\\s+region\\s+(?:shows|displays)\\s+([^.;\\r\\n]+)`, 'iu').exec(expected)?.[1];
    if (!summary) return false;
    const field = new RegExp(`(?:^|,)\\s*(?:and\\s+)?${literalLabelPattern(control.name)}\\s+(${literalLabelPattern(label)})(?=\\s*(?:,|and\\b|$))`, 'iu').exec(summary);
    return field?.[1] === label;
  };
  let regionLocator;
  if (listsLabel(region.name) && regions.filter(candidate => candidate.name === region.name).length === 1) {
    regionLocator = { name: region.name };
  } else {
    const headings = nodes.filter(node => node.role === 'heading' && !node.in_frame);
    const owners = headings.filter(node => node.region_refs?.length === 1 && node.region_refs[0] === regionRef && listsLabel(node.name));
    if (owners.length !== 1 || headings.filter(node => node.name === owners[0].name).length !== 1) return null;
    regionLocator = { name: owners[0].name, by_heading: true };
  }
  const controls = nodes.filter(node => node.role === 'combobox' && !node.in_frame && node.name === control.name);
  const scoped = controls.filter(node => node.region_refs?.includes(regionRef));
  if (scoped.length !== 1 || scoped[0].ref !== control.ref) return null;
  return { target:control.name, control:'combobox', exact_name:true, ref:control.ref, region:regionLocator,
    unscoped_control_unique:controls.length === 1 };
}

const availabilityPhrase='(?:available\\s+(?:to choose|for selection)|can be (?:chosen|selected))';
function expectsNativeOptionAvailability(step) {
  const action=authoredText(step.action);
  return /\b(?:inspect|review|verify|confirm|check|observe)\b/i.test(action)
    && !authoredActionClauses(action).some(clause=>/^(?:(?:given|when|then|and|i|the user|user)\s+)*(?:select|choose|pick)\b/i.test(clause))
    && new RegExp(`\\b${availabilityPhrase}\\b`,'iu').test(authoredText(step.expected_result));
}

function observedOptionAvailability(step,nodes) {
  if(!expectsNativeOptionAvailability(step))return null;
  const raw=authoredText(step.expected_result), action=authoredText(step.action);
  const expected=parameterTemplateParts(raw)?.map(part=>part.key?'\u0000':part.literal).join('')??raw;
  const proofs=nodes.flatMap(option=>{
    if(option.role!=='option'||!option.name||option.disabled||!option.choice_owner||option.in_frame
      ||/^(?:please\s+)?(?:choose|select|pick)\b/i.test(option.name)
      ||/<secret>|\[(?:private|redacted)\b/i.test(option.name))return [];
    const owner=nodes.find(candidate=>candidate.ref===option.choice_owner);
    const scope=nativeOptionScope(owner,nodes);
    if(!scope||owner.disabled||/<secret>|\[(?:private|redacted)\b/i.test([scope.target,scope.dialog].join(' ')))return [];
    const ownerName=new RegExp(literalLabelPattern(scope.target),'iu');
    if(!ownerName.test(action))return [];
    const label=literalLabelPattern(option.name);
    const match=new RegExp(`(["“'‘]?)(${label})(["”'’]?)\\s+(?:(?:role|choice|option)\\s+)?(?:is\\s+)?${availabilityPhrase}\\b`,'iu').exec(expected);
    if(!match||(match[1]||match[3])&&match[2]!==option.name
      || nodes.filter(candidate=>candidate.role==='option'&&candidate.choice_owner===scope.ref&&candidate.name===option.name).length!==1)return [];
    const other=expected.slice(0,match.index)+' '+expected.slice(match.index+match[0].length);
    const independentText=new RegExp(label,'iu').test(other)||/\b(?:visible|independent(?:ly)?|standalone|outside)\b/i.test(other);
    return [{...scope,option_label:option.name,...(!independentText?{substitutes_bare_text_check:true}:{})}];
  });
  return proofs.length===1?proofs[0]:null;
}

function selectedOptionLabelOutcome({ step, actedControl, nodes, label, afterOtherAction = false }) {
  const rawExpected = authoredText(step.expected_result), action = authoredText(step.action).trim();
  // Other authored fields may use scoped bindings. Keep those spans opaque
  // while matching a separate literal label and its named select.
  const expected = parameterTemplateParts(rawExpected)?.map(part=>part.key?'\u0000':part.literal).join('') ?? rawExpected;
  const names = option => typeof option === 'string' && option.trim() && option.length <= 160 && !parameterTemplateParts(option);
  const observedLabel = option => {
    if (!names(option)) return null;
    const matcher = new RegExp(literalLabelPattern(option), 'iu');
    if (!matcher.test(expected)) return null;
    const purpose = expected.replace(matcher, ' ');
    return /\b(?:value|id|identifier|uuid|DOM|attribute|markup|not|never|unselected|deselected)\b/i.test(purpose) ? null : matcher;
  };
  if (actedControl) {
    const matcher = observedLabel(label);
    if (!matcher?.test(action)
      || !/\b(?:select(?:ed|ion)|chosen|shows?|shown|displays?|displayed|(?:visible|option) label|set to)\b/i.test(expected)) return null;
    return selectedOptionProof(actedControl, nodes, label);
  }
  const readOnly = /^(?:(?:given|then|and|i|the user|user)\s+)*(?:retain|keep|leave|check|confirm|verify|assert|observe|inspect)\b/i.test(action);
  if (!readOnly && !afterOtherAction) return null;
  const choiceClauses = authoredActionClauses(action).filter(clause=>
    /^(?:(?:given|when|then|and|i|the user|user)\s+)*(?:select|choose|pick)\b/i.test(clause));
  const proofs = nodes.flatMap(option => {
    if (option.role !== 'option' || !option.selected || !option.choice_owner) return [];
    const matcher = observedLabel(option.name);
    const owner = nodes.find(control => control.ref === option.choice_owner);
    if (!matcher || !owner || !names(owner.name) || !readOnly && choiceClauses.some(clause=>matcher.test(clause))) return [];
    const controlName=literalLabelPattern(owner.name), optionName=literalLabelPattern(option.name);
    const relation = new RegExp(`${controlName}["”'’]?\\s+(?:(?:dropdown|combobox|selection)\\s+)?(?:shows?|showing|displays?|displaying|indicates?|indicating|remains(?:\\s+(?:set to|selected as))?|(?:is\\s+)?(?:set to|selected as))\\s+["“'‘]?${optionName}`, 'iu');
    const selectionState = `(?:(?:is|remains)\\s+)?(?:preselected|selected)\\b`;
    const leadingLabel = new RegExp(`${optionName}["”'’]?\\s+${controlName}["”'’]?\\s+(?:(?:dropdown|combobox|selection)\\s+)?${selectionState}`, 'iu');
    const trailingState = new RegExp(`${controlName}["”'’]?\\s+(?:(?:dropdown|combobox|selection)\\s+)?["“'‘]?${optionName}["”'’]?\\s+${selectionState}`, 'iu');
    const selectedPhrase = relation.exec(expected)||leadingLabel.exec(expected)||trailingState.exec(expected);
    if (!selectedPhrase) {
      const scope = selectedOptionRegionScope(owner, nodes, expected, option.name);
      const proof = scope && selectedOptionProof(owner, nodes, option.name, scope);
      return proof ? [proof] : [];
    }
    const proof = selectedOptionProof(owner, nodes, option.name);
    if (!proof) return [];
    const before = expected.slice(0, selectedPhrase.index), after = expected.slice(selectedPhrase.index + selectedPhrase[0].length);
    const independentTextCheck = matcher.test(before + ' ' + after)
      || /\b(?:independent(?:ly)?|separate(?:ly)?|standalone|outside)\b/i.test(after)
      || /^["”'’]?\s+(?:(?:is|must be|should be)\s+)?(?:visible|appears|is shown)\b/i.test(after);
    return [{ ...proof, ...(!independentTextCheck ? { substitutes_bare_text_check: true } : {}) }];
  });
  return proofs.length === 1 ? proofs[0] : null;
}

/** Name the remaining obligations independently of the value receipts.
 * A field match cannot also establish the row containing that field. */
function groupedFormContract(step, selected) {
  if (!selected?.expected?.literal) return null;
  const target = literalLabelPattern(selected.target), label = literalLabelPattern(selected.expected.literal);
  const selection = new RegExp(`^${target}(?:\\s+(?:dropdown|combobox|selection))?\\s+(?:shows|displays|indicates|remains(?:\\s+set to)?|is set to)\\s+["“']?${label}["”']?$`, 'iu');
  const retain = new RegExp(`^(?:retain|keep|leave)\\s+(?:the\\s+)?(?:${target}\\s+["“']?${label}["”']?|["“']?${label}["”']?\\s+${target})$`, 'iu');
  const field = /^([\p{L}\p{N}][\p{L}\p{N} _-]{0,99}?)(?:\s+field)?(?:\s+(?:shows|displays|retains|value (?:is|equals))\s+|\s*=\s*)(.+)$/iu;
  const clean = value => value.trim().replace(/\s*[.!]$/, '');
  const clauses = value => outcomeClauses(value, { commas: true }).map(clean).filter(Boolean);
  const fields = [];
  const outstanding = [];
  let selectionCount = 0;
  for (const clause of clauses(authoredText(step.expected_result))) {
    const expectation = clause.replace(/^(?:and\s+)?(?:the\s+)?(?:form (?:shows|displays)\s+)?/i, '');
    if (selection.test(expectation)) { selectionCount++; continue; }
    const match = field.exec(expectation);
    if (!match) return null;
    const value = authoredValue(match[2]);
    const qualified = !value && /^(.+?)\s+(?:on|in|within)\s+(?:the\s+)?([\p{L}\p{N}][\p{L}\p{N} _/-]{0,100}\s+(?:row|group|region|dialog|panel|section|form|editor))$/iu.exec(match[2]);
    const expected = value || (qualified && authoredValue(qualified[1]));
    if (!expected?.parameter) return null;
    fields.push({ target: match[1], expected });
    if (qualified) outstanding.push({ kind: 'outcome_scope', target: match[1], scope: qualified[2] });
  }
  if (selectionCount !== 1 || fields.length < 2 || fields.length > 12
    || new Set(fields.map(item => nameKey(item.target))).size !== fields.length) return null;
  const parsedSet = authoredSetFormContract(authoredText(step.action));
  if (parsedSet) {
    const remaining = new Map(fields.map(item => [nameKey(item.target), item.expected.parameter]));
    for (const input of parsedSet.fields) {
      const targetKey = nameKey(input.target);
      if (!remaining.has(targetKey) || remaining.get(targetKey) !== normalizeParameterKey(input.expression)) return null;
      remaining.delete(targetKey);
      if (input.scope) outstanding.push({ kind: 'action_scope', target: input.target, scope: input.scope });
    }
    for (const instruction of parsedSet.retained) {
      if (!retain.test(instruction)) outstanding.push({ kind: 'retained_state', instruction });
    }
    return remaining.size ? null : { fields, outstanding };
  }
  const action = authoredText(step.action).trim().replace(/^(?:(?:in|inside|within|on)\s+the\s+[\p{L}\p{N} _/-]+\s+(?:details|dialog|form|panel|section|editor),|complete\s+(?:the\s+)?[\p{L}\p{N} _/-]+\s+(?:details|form|fields):)\s*/iu, '');
  const remaining = [...fields];
  for (const clause of clauses(action)) {
    for (const command of authoredActionClauses(clause)) {
      const text = command.replace(/^and\s+/i, '');
      if (retain.test(text)) continue;
      const index = remaining.findIndex(item => {
        const fieldName = literalLabelPattern(item.target);
        const reference = literalLabelPattern(tokenFor(item.expected.parameter));
        return new RegExp(`^(?:(?:enter|type)\\s+(?:${reference}\\s+(?:into|in|to)\\s+(?:the\\s+)?${fieldName}(?:\\s+field)?|(?:the\\s+)?${fieldName}\\s*=\\s*${reference})|fill\\s+(?:the\\s+)?${fieldName}(?:\\s+field)?\\s+with\\s+${reference})$`, 'iu').test(text);
      });
      if (index < 0) return null;
      remaining.splice(index, 1);
    }
  }
  return remaining.length ? null : { fields, outstanding };
}

function groupedFormOutcomes(step, selected) {
  const contract = groupedFormContract(step, selected);
  return contract && !contract.outstanding.length ? contract.fields : null;
}

function selectedOptionRegionMatches(scope, region) {
  const exactRole = (node, role, name) => {
    if (callMethod(node) !== 'getByRole' || !isPage(node.callee.object) || node.arguments.length !== 2 || quoted(node.arguments[0]) !== role) return false;
    const options = exactOptions(node.arguments[1]);
    return options?.size === 2 && quoted(options.get('name')) === name;
  };
  if (!region.by_heading) return exactRole(scope, 'region', region.name);
  if (callMethod(scope) !== 'filter' || scope.arguments.length !== 1) return false;
  const parent = scope.callee.object, options = scope.arguments[0], has = options?.properties?.[0];
  return callMethod(parent) === 'getByRole' && isPage(parent.callee.object) && parent.arguments.length === 1
    && quoted(parent.arguments[0]) === 'region' && options?.type === 'ObjectExpression' && options.properties.length === 1
    && has.type === 'Property' && has.kind === 'init' && optionName(has) === 'has' && exactRole(has.value, 'heading', region.name)
    && has.value.callee.object.name === parent.callee.object.name;
}

function selectedControlMatches(node, requirement) {
  if (callMethod(node) !== 'getByRole' || quoted(node.arguments[0]) !== 'combobox'
    || quoted(exactOptions(node.arguments[1])?.get('name')) !== requirement.target) return false;
  const scope = node.callee.object;
  if (requirement.region) return selectedOptionRegionMatches(scope, requirement.region);
  return requirement.dialog
    ? callMethod(scope) === 'getByRole' && isPage(scope.callee.object) && quoted(scope.arguments[0]) === 'dialog'
      && quoted(exactOptions(scope.arguments[1])?.get('name')) === requirement.dialog
    : isPage(scope);
}

function selectedOptionLabelSource(requirement) {
  const role = (kind, name) => `getByRole(${JSON.stringify(kind)}, { name: ${JSON.stringify(name)}, exact: true })`;
  const region = requirement.region;
  const scope = region?.by_heading ? `page.getByRole("region").filter({ has: page.${role('heading', region.name)} })`
    : region ? `page.${role('region', region.name)}` : requirement.dialog ? `page.${role('dialog', requirement.dialog)}` : 'page';
  return `await expect(${scope}.${role('combobox', requirement.target)}.locator("option:checked")).toHaveText(${JSON.stringify(requirement.expected.literal)});`;
}

function availableOptionOutcomes(requirement) {
  return requirement?[
    {...requirement,id:'available-option-present',kind:'available option',required_matchers:['toHaveCount(1)']},
    {...requirement,id:'available-option-enabled',kind:'available option',required_matchers:['toBeEnabled']}
  ]:[];
}

function availableOptionSource(requirement) {
  const role=(kind,name)=>`getByRole(${JSON.stringify(kind)}, { name: ${JSON.stringify(name)}, exact: true })`;
  const scope=requirement.dialog?`page.${role('dialog',requirement.dialog)}`:'page';
  const option=`${scope}.${role('combobox',requirement.target)}.${role('option',requirement.option_label)}`;
  return `await expect(${option}).${requirement.required_matchers[0]==='toHaveCount(1)'?'toHaveCount(1)':'toBeEnabled()'};`;
}

function availableOptionHasVisibilityCheck(source,requirement) {
  if(!requirement.substitutes_bare_text_check)return false;
  return parseNativeSourceAliases(source).body.some(statement=>{
    const call=awaitedCall(statement), target=assertionCall(call)?.expectCall.arguments[0];
    return ['toBeVisible','toBeHidden'].includes(callMethod(call))&&locatorMatches(target,{...requirement,kind:'available option'});
  });
}

function authoredEditableTextOutcome(step, target) {
  if (target?.role !== 'textbox' || !target.name || target.in_frame) return null;
  const name = literalLabelPattern(target.name);
  const expected = authoredText(step.expected_result);
  const relation = new RegExp(`${name}["”'’]?(?:\\s+(?:(?:editor|textbox|field)\\s+)?(?:shows?|displays?|retains?|is set to)\\s+|\\s*=\\s*)`, 'iu').exec(expected);
  const action = authoredText(step.action);
  if (!relation || !new RegExp(name, 'iu').test(action)) return null;
  const rest = expected.slice(relation.index + relation[0].length);
  const match = /^["“'`]?(@[tsr]\.(?:\[(?:\\.|[^\\\]\r\n])+\]|[A-Za-z][A-Za-z0-9_-]*))["”'`]?(?=$|[.,;\s])/i.exec(rest);
  const reference = match?.[1], parameter = reference && normalizeParameterKey(reference);
  if (!parameter || !(parameterTemplateParts(action)||[]).some(part=>part.key===parameter)) return null;
  const dialog = target.context?.findLast(parent=>parent.role==='dialog'&&parent.name)?.name;
  return { id: `editable-text-${target.ref}`, kind:'editable text', target:target.name, control:'textbox', exact_name:true,
    ...(dialog?{dialog}:{}), reference, expected:{parameter}, required_matchers:['toHaveText'] };
}

function scopedTextboxSource(requirement) {
  const role = (kind, name) => `getByRole(${JSON.stringify(kind)}, { name: ${JSON.stringify(name)}, exact: true })`;
  const scope = requirement.dialog ? `page.${role('dialog', requirement.dialog)}` : 'page';
  return `${scope}.${role('textbox', requirement.target)}`;
}

function editableTextOutcomeSource(requirement) {
  const [matcher] = requirement.required_matchers;
  return `await expect(${scopedTextboxSource(requirement)}).${matcher}(params[${JSON.stringify(requirement.expected.parameter)}]);`;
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
  if (requirement.kind==='sign-in control') return signInControlMatches(node,requirement);
  if (requirement.observed_role) {
    const options=method==='getByRole'&&exactOptions(node.arguments[1]), scope=node.callee?.object;
    if (!options || node.arguments.length!==2 || options.size!==2 || quoted(node.arguments[0])!==requirement.observed_role
      || quoted(options.get('name'))!==requirement.target) return false;
    if (isPage(scope)) return true;
    const dialog=callMethod(scope)==='getByRole'&&exactOptions(scope.arguments[1]);
    return Boolean(requirement.observed_dialog&&dialog?.size===2&&isPage(scope.callee.object)&&quoted(scope.arguments[0])==='dialog'
      && quoted(dialog.get('name'))===requirement.observed_dialog);
  }
  if (requirement.kind === 'selected option label') return method === 'locator' && node.arguments.length === 1
    && quoted(node.arguments[0]) === 'option:checked' && selectedControlMatches(node.callee.object, requirement);
  if (requirement.kind === 'available option') {
    const options=method==='getByRole'&&exactOptions(node.arguments[1]);
    return Boolean(options?.size===2&&node.arguments.length===2&&quoted(node.arguments[0])==='option'
      &&quoted(options.get('name'))===requirement.option_label&&selectedControlMatches(node.callee.object,requirement));
  }
  if (requirement.kind === 'editable text' || requirement.kind === 'observed exact field value') {
    const scope=node.callee.object;
    const matches=method==='getByRole' && quoted(node.arguments[0])==='textbox'
      && quoted(exactOptions(node.arguments[1])?.get('name'))===requirement.target;
    return matches && (requirement.dialog ? callMethod(scope)==='getByRole' && isPage(scope.callee.object)
      && quoted(scope.arguments[0])==='dialog' && quoted(exactOptions(scope.arguments[1])?.get('name'))===requirement.dialog : isPage(scope));
  }
  if (structuralRoles.has(requirement.control) && method !== 'getByRole') return false;
  if (['first', 'last', 'nth', 'filter'].includes(method)) return !['first', 'last', 'nth'].includes(method) && locatorMatches(node.callee.object, requirement);
  const comparison = requirement.exact_name ? value => String(value || '').replace(/\s+/g, ' ').trim() : nameKey;
  const named = value => comparison(value) === comparison(requirement.target);
  const textIdentity = value => requirement.kind==='exact text'&&nameKey(value?.replace(/[-_]/g,' '))===nameKey(requirement.target);
  if (method === 'getByRole') {
    const options = exactOptions(node.arguments[1]);
    const role = quoted(node.arguments[0]), subject = options?.get('name');
    const allowed = roles[requirement.control];
    // A protected landmark is absent on the current page. An unrelated frame,
    // container, or extra role filter could also produce a false zero match.
    if (structuralRoles.has(requirement.control) && requirement.kind === 'hidden'
      && (!isPage(node.callee.object) || options?.size !== 2)) return false;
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

function assertionCall(call) {
  let expectCall = call?.callee?.object, negated = false;
  if (member(expectCall) === 'not') { negated = true; expectCall = expectCall.object; }
  if (expectCall?.type !== 'CallExpression' || expectCall.optional || expectCall.callee?.name !== 'expect') return null;
  return { expectCall, negated };
}

function sourceCheck(call) {
  const assertion = assertionCall(call);
  if (!assertion) return null;
  const { expectCall, negated } = assertion;
  const matcher = callMethod(call);
  const takesValue = ['toHaveURL', 'toHaveValue', 'toHaveText', 'toHaveCount'].includes(matcher);
  const options = call.arguments[takesValue ? 1 : 0];
  if (call.arguments.length > (takesValue ? 2 : 1) || options && (options.type !== 'ObjectExpression'
    || options.properties.some(property => optionName(property) !== 'timeout'))) return null;
  const argument = takesValue ? call.arguments[0] : undefined;
  const signature = matcher === 'toHaveCount' && argument?.type === 'Literal' && [0,1].includes(argument.value) ? `toHaveCount(${argument.value})` : matcher;
  return { matcher: `${negated ? '!' : ''}${signature}`, target: expectCall.arguments[0], argument };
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

function selectedControlHasInvalidLabelCheck(source, requirement) {
  const namedRole = (locator, role, name) => callMethod(locator) === 'getByRole' && quoted(locator.arguments[0]) === role
    && locator.arguments[1]?.properties?.some(property => optionName(property) === 'name' && quoted(property.value) === name);
  const namedControl = locator => {
    const matches = namedRole(locator, 'combobox', requirement.target)
      || callMethod(locator) === 'getByLabel' && quoted(locator.arguments[0]) === requirement.target;
    if (!matches) return false;
    const scope = locator.callee.object;
    if (requirement.region) return selectedOptionRegionMatches(scope, requirement.region) || requirement.unscoped_control_unique && isPage(scope);
    return isPage(scope) || Boolean(requirement.dialog && namedRole(scope, 'dialog', requirement.dialog));
  };
  return parseNativeSourceAliases(source).body.some(statement => {
    const call = awaitedCall(statement), target = assertionCall(call)?.expectCall.arguments[0];
    if (callMethod(call) === 'toHaveValue') return namedControl(target)
      && (!requirement.region || quoted(call.arguments[0]) === requirement.expected.literal);
    return callMethod(call) === 'toHaveAttribute' && ['selected', 'aria-selected'].includes(quoted(call.arguments[0]))
      && namedRole(target, 'option', requirement.expected.literal) && namedControl(target.callee.object);
  });
}

function editableControlHasValueCheck(source, requirement) {
  return parseNativeSourceAliases(source).body.some(statement=>{
    const call=awaitedCall(statement), target=assertionCall(call)?.expectCall.arguments[0];
    if(callMethod(call)!=='toHaveValue')return false;
    if(callMethod(target)==='getByLabel')return quoted(target.arguments[0])===requirement.target;
    return callMethod(target)==='getByRole'&&quoted(target.arguments[0])==='textbox'
      && target.arguments[1]?.properties?.some(property=>optionName(property)==='name'&&quoted(property.value)===requirement.target);
  });
}

const awaitedCall = statement => statement.type === 'ExpressionStatement' && statement.expression?.type === 'AwaitExpression'
  ? statement.expression.argument : null;

/** Replace a redundant, broad final value assertion with its proven scope.
 * An unrelated field, different expected value, or explicit alternative scope
 * remains a separate check and cannot stand in for the recorded outcome. */
function scopeConfirmedFieldAssertions(source, requirements) {
  if (!requirements.length) return source;
  let original, expanded;
  try {
    original = parse(source, { ecmaVersion: 'latest', allowAwaitOutsideFunction: true }).body;
    expanded = parseNativeSourceAliases(source).body;
  } catch { return source; }
  for (let index = expanded.length - 1; index >= 0; index--) {
    if (hasTransition(expanded[index])) break;
    const check = sourceCheck(awaitedCall(expanded[index]));
    if (check?.matcher !== 'toHaveValue') continue;
    const control = literalRoleOptions(check.target, 'textbox');
    if (!control?.name) continue;
    const scope = check.target.callee.object;
    const observed = requirements.find(requirement => {
      if (requirement.target !== control.name || !exactArgument(check.argument, requirement.expected)) return false;
      const dialog = literalRoleOptions(scope, 'dialog');
      return isPage(scope) || Boolean(requirement.dialog && dialog && isPage(scope.callee.object)
        && (!dialog.name || dialog.name === requirement.dialog));
    });
    if (!observed) continue;
    const target = sourceCheck(awaitedCall(original[index]))?.target;
    if (!target) continue;
    source = source.slice(0, target.start) + scopedTextboxSource(observed) + source.slice(target.end);
  }
  return source;
}

function literalRoleOptions(call, role) {
  if (callMethod(call) !== 'getByRole' || quoted(call.arguments[0]) !== role || call.arguments.length > 2) return null;
  if (!call.arguments[1]) return {};
  const options = call.arguments[1];
  if (options.type !== 'ObjectExpression' || options.properties.some(property =>
    property.type !== 'Property' || property.computed || property.kind !== 'init' || property.method)) return null;
  const fields = new Map(options.properties.map(property => [optionName(property), property.value]));
  if (fields.size !== options.properties.length || [...fields.keys()].some(key => !['name', 'exact'].includes(key))) return null;
  const name = quoted(fields.get('name'));
  if (fields.has('name') && !name || fields.has('exact') && fields.get('exact').value !== true) return null;
  return { name, exact: fields.has('exact') };
}

/** The final observation only proves the trailing assertions. Tighten a
 * default substring button locator when its current dialog and exact target
 * are both unique, and that same scope contains a real substring collision. */
function strengthenScopedButtonAssertions(source, targets = []) {
  const dialogs = targets.filter(node => node.role === 'dialog');
  if (!dialogs.length) return source;
  let original, statements;
  try {
    original = parse(source, { ecmaVersion: 'latest', allowAwaitOutsideFunction: true }).body;
    statements = parseNativeSourceAliases(source).body;
  }
  catch { return source; }
  const normalized = value => String(value || '').replace(/[\u00ad\u200b]/g, '').trim().replace(/\s+/g, ' ');
  const contains = (value, name) => normalized(value).toLowerCase().includes(normalized(name).toLowerCase());
  const safeName = value => typeof value === 'string' && Boolean(normalized(value)) && !/<secret>|@(?:t|s|r)\.|\[(?:private|redacted)\b/i.test(value);
  const exactRole = (role, name) => `getByRole(${JSON.stringify(role)}, { name: ${JSON.stringify(name)}, exact: true })`;
  for (let index = statements.length - 1; index >= 0; index--) {
    const statement = statements[index];
    if (statement.type === 'EmptyStatement') continue;
    const call = awaitedCall(statement), assertion = assertionCall(call);
    if (!assertion) break;
    if (assertion.negated || !['toBeVisible', 'toBeEnabled', 'toBeDisabled', 'toBeAttached'].includes(callMethod(call))) continue;
    const subject = assertion.expectCall.arguments[0], scope = subject?.callee?.object;
    const button = literalRoleOptions(subject, 'button'), dialog = literalRoleOptions(scope, 'dialog');
    if (!button || button.exact || !safeName(button.name) || !dialog || !isPage(scope.callee.object)) continue;
    const matchingDialogs = dialogs.filter(node => !dialog.name || (dialog.exact ? normalized(node.name) === normalized(dialog.name) : contains(node.name, dialog.name)));
    if (matchingDialogs.length !== 1) continue;
    const owner = matchingDialogs[0];
    if (!owner.ref || !safeName(owner.name) || dialog.name && normalized(owner.name) !== normalized(dialog.name)) continue;
    const scopedButtons = targets.filter(node => node.role === 'button' && node.dialog_refs?.includes(owner.ref));
    const exactMatches = scopedButtons.filter(node => normalized(node.name) === normalized(button.name));
    if (exactMatches.length !== 1 || !exactMatches[0].ref || !scopedButtons.some(node => node !== exactMatches[0] && contains(node.name, button.name))) continue;
    const originalLocator = assertionCall(awaitedCall(original[index]))?.expectCall.arguments[0];
    if (!originalLocator) continue;
    const hardened = `${scope.callee.object.name}.${exactRole('dialog', owner.name)}.${exactRole('button', button.name)}`;
    source = source.slice(0, originalLocator.start) + hardened + source.slice(originalLocator.end);
  }
  return source;
}

const visibleTextScopeRoles = new Set(['dialog', 'region', 'group', 'form', 'listitem', 'row', 'cell']);

function namedTextScope(locator) {
  let hasExactName = false;
  for (let scope = locator; callMethod(scope) === 'getByRole'; scope = scope.callee.object) {
    const role = quoted(scope.arguments[0]);
    const options = literalRoleOptions(scope, role);
    if (!visibleTextScopeRoles.has(role) || !options || options.name && !options.exact) return false;
    hasExactName ||= Boolean(options.name && options.exact);
    if (isPage(scope.callee.object)) return hasExactName;
  }
  return false;
}

/** Text queries include hidden DOM copies. A positive visibility assertion
 * inside an exact named scope can ignore them while still failing on multiple
 * visible matches. Keep the predicate on the assertion, never on its action. */
function strengthenScopedVisibleTextAssertions(source) {
  let original, expanded;
  try {
    original = parse(source, { ecmaVersion: 'latest', allowAwaitOutsideFunction: true }).body;
    expanded = parseNativeSourceAliases(source).body;
  } catch { return source; }
  for (let index = expanded.length - 1; index >= 0; index--) {
    const call = awaitedCall(expanded[index]);
    const assertion = assertionCall(call);
    if (assertion?.negated !== false || callMethod(call) !== 'toBeVisible') continue;
    const text = assertion.expectCall.arguments[0];
    if (callMethod(text) !== 'getByText' || text.arguments.length !== 2
      || exactOptions(text.arguments[1])?.size !== 1 || !namedTextScope(text.callee.object)) continue;
    const label = text.arguments[0];
    const parameter = label.type === 'MemberExpression' && label.computed && !label.optional
      && label.object?.name === 'params' && typeof quoted(label.property) === 'string';
    if (!quoted(label)?.trim() && !parameter) continue;
    const originalLocator = assertionCall(awaitedCall(original[index]))?.expectCall.arguments[0];
    if (!originalLocator) continue;
    const { end } = originalLocator;
    source = source.slice(0, end) + '.filter({ visible: true })' + source.slice(end);
  }
  return source;
}

function visibleSubjectMightMatch(target, role, name) {
  const method = callMethod(target);
  if (method === 'filter') return visibleSubjectMightMatch(target.callee.object, role, name);
  if (method === 'getByRole' && quoted(target.arguments[0]) !== role) return false;
  if (!['getByRole', 'getByText', 'getByLabel'].includes(method)) return false;
  const options = target.arguments[1]?.properties || [];
  const label = quoted(method === 'getByRole' ? options.find(property => optionName(property) === 'name')?.value : target.arguments[0]);
  return label === null || (exactOptions(target.arguments[1]) ? label.trim() === name.trim() : nameKey(name).includes(nameKey(label)));
}

const nestedLocatorSteps = new Set([...locatorSteps, 'getByPlaceholder', 'getByTitle', 'getByAltText', 'first', 'last', 'nth']);

function readOnlyNavigationPlan(source, { allowNestedLocators = false } = {}) {
  const navigations = [], finalChecks = [];
  const isValue = node => {
    if (node?.type === 'Literal') return true;
    if (node?.type === 'MemberExpression') return !node.optional && node.computed && node.object?.name === 'params' && quoted(node.property) !== null;
    if (node?.type === 'TemplateLiteral') return node.expressions.every(isValue);
    if (node?.type === 'BinaryExpression') return node.operator === '+' && isValue(node.left) && isValue(node.right);
    if (node?.type === 'ArrayExpression') return node.elements.every(isValue);
    return node?.type === 'ObjectExpression' && node.properties.every(property => property.type === 'Property'
      && !property.computed && !property.method && property.kind === 'init' && (isValue(property.value) || allowNestedLocators && isTarget(property.value)));
  };
  const isTarget = target => {
    if (isPage(target)) return true;
    const method = callMethod(target);
    if (allowNestedLocators) return nestedLocatorSteps.has(method) && isTarget(target.callee.object) && target.arguments.every(isValue);
    return isPage(target?.callee?.object) && locatorSteps.has(method) && method !== 'frameLocator'
      && !(method === 'getByRole' && ['group', 'row', 'form', 'table'].includes(quoted(target.arguments[0]))) && target.arguments.every(isValue);
  };
  for (const statement of parseNativeSourceAliases(source).body) {
    if (statement.type === 'EmptyStatement') continue;
    if (statement.type === 'VariableDeclaration' && statement.kind === 'const' && statement.declarations.every(declaration =>
      declaration.id.type === 'Identifier' && (isValue(declaration.init) || isTarget(declaration.init)))) continue;
    const call = awaitedCall(statement), method = callMethod(call);
    if (method === 'goto' && isPage(call.callee.object)) {
      const [argument, options] = call.arguments;
      const destination = literalRoute(quoted(argument));
      if (!destination || call.arguments.length > 2 || options && (options.type !== 'ObjectExpression' || options.properties.some(property =>
        property.type !== 'Property' || property.computed || property.method || property.kind !== 'init' || property.value.type !== 'Literal'))) return null;
      navigations.push({ destination, argument, call });
      finalChecks.length = 0;
      continue;
    }
    if (['waitForURL', 'waitForLoadState'].includes(method) && isPage(call.callee.object) && call.arguments.every(isValue)) continue;
    if (allowNestedLocators && method === 'waitFor' && isTarget(call.callee.object) && call.arguments.every(isValue)) continue;
    const check = sourceCheck(call);
    const assertion = assertionCall(call)?.expectCall;
    if (!assertion || !isTarget(assertion.arguments[0]) || !assertion.arguments.slice(1).every(isValue) || !call.arguments.every(isValue)
      || !allowNestedLocators && !check) return null;
    if (check) finalChecks.push(check);
  }
  return { navigations, finalChecks };
}

function capturedEntryRoute(source) {
  const entry = parseNativeSourceAliases(source || '').body.map(awaitedCall).find(call =>
    callMethod(call) === 'goto' && isPage(call.callee.object));
  return entry ? literalRoute(quoted(entry.arguments[0])) : null;
}

function authoredNavigationContract(step, startUrl, entrySource) {
  const authored = directAuthoredNavigation(step.action);
  if (!authored) return null;
  const entry = capturedEntryRoute(entrySource);
  const reviewed = startUrl === undefined ? entry : literalRoute(startUrl);
  if (!reviewed?.origin || authored.origin && reviewed.origin !== authored.origin) throw Object.assign(new Error('The authored direct navigation needs a reviewed Start URL on the same application origin.'), {
    code: 'AUTOMATION_UPSTREAM_NAVIGATION_DENIED', statusCode: 422, nonRetryable: true, failure_stage: 'context'
  });
  // Dot segments can leave a normalized relative route beginning with //.
  // Keep that value as a path on the verified application origin.
  const route = authored.origin ? authored : literalRoute(reviewed.origin + authored.path);
  return { route, entry: entry?.origin === reviewed.origin ? entry : null };
}

/** A start-page redirect is insufficient when a specific protected URL was
 * authored. Only fix the URL literal of a single proven read-only proposal. */
function preserveAuthoredNavigation(source, contract, { repair = false } = {}) {
  if (!contract) return source;
  const { route, entry } = contract;
  const navigations = readOnlyNavigationPlan(source, { allowNestedLocators: true })?.navigations;
  if (navigations?.length && navigations.length <= 2 && navigations.every(item => item.destination.origin === route.origin)) {
    const final = navigations.at(-1);
    const validPrefix = navigations.length === 1 || entry?.href === navigations[0].destination.href && entry.href !== route.href;
    if (validPrefix && final.destination.href === route.href) return source;
    const { argument, call } = final;
    // Alias expansion can refer to a declaration used by an assertion. Only
    // replace a literal that appears directly at the authored call site.
    if (repair && navigations.length === 1 && argument.start >= call.start && argument.end <= call.end && readOnlyNavigationPlan(source)) {
      return source.slice(0, argument.start) + JSON.stringify(route.href) + source.slice(argument.end);
    }
  }
  throw Object.assign(new Error('Navigate the main page to the exact authored destination on the reviewed application origin before checking the outcome. Use one awaited page.goto with a literal destination and preserve only any confirmed initial entry.'), {
    code: 'AUTOMATION_UPSTREAM_AUTHORED_NAVIGATION_SOURCE_INCOMPLETE', statusCode: 422, nonRetryable: true,
    validation_errors: [{ path: '/action', keyword: 'authored_navigation', message: 'Use awaited main-page navigation to the exact authored destination before the final assertions.' }]
  });
}

/** Complete explicit final-page expectations in a straight-line draft. The
 * assertions are planned work and still require normal source and run checks. */
function completeDirectNavigationOutcomes(source, step, requirements, entrySource) {
  const route = directAuthoredNavigation(step.action);
  if (!route || !requirements.some(outcome => outcome.exact_name && ['visible', 'hidden'].includes(outcome.kind))) return source;
  const plan = readOnlyNavigationPlan(source);
  if (!plan) return source;
  const { navigations, finalChecks } = plan;
  const destination = navigations.at(-1)?.destination;
  if (!destination || destination.path !== route.path || route.origin && destination.origin !== route.origin || navigations.length > 2) return source;
  if (navigations.length === 2) {
    if (capturedEntryRoute(entrySource)?.href !== navigations[0].destination.href) return source;
  }
  const additions = new Set();
  for (const outcome of missingAuthoredOutcomes(source, requirements)) {
    const { kind, target } = outcome;
    const authoredRoles = roles[outcome.control];
    if (!outcome.exact_name || !['visible', 'hidden'].includes(kind) || authoredRoles?.length !== 1
      || /\[(?:private|redacted)\b/i.test(target)) continue;
    const [role] = authoredRoles;
    const opposite = kind === 'visible' ? 'hidden' : 'visible';
    if (requirements.some(item => item.kind === opposite && roles[item.control]?.includes(role) && nameKey(item.target) === nameKey(target))
      || finalChecks.some(check => matchers[opposite].includes(check.matcher) && visibleSubjectMightMatch(check.target, role, target))) continue;
    additions.add(`await expect(page.getByRole(${JSON.stringify(role)}, {name: ${JSON.stringify(target)}, exact: true})).${matchers[kind][0]}();`);
  }
  return additions.size ? `${source}\n${[...additions].join('\n')}` : source;
}

function assertAuthoredOutcomes(source, requirements) {
  const missing = missingAuthoredOutcomes(source, requirements);
  if (!missing.length) return;
  const additional = missing.map(({ id, kind, target, observed_role, required_matchers: expected }) =>
    `${id} needs ${expected.join(' or ')} for ${observed_role
      ? `the uniquely observed getByRole(${JSON.stringify(observed_role)}, { name: ${JSON.stringify(target)}, exact: true })`
      : target ? `the authored ${target} control` : kind}`).join('. ');
  throw Object.assign(new Error(`The executable section does not yet cover every recognized authored outcome. ${additional}. Add the precise awaited checks after the final action and retain the authored values, polarity and confirmed browser actions.`), {
    code: 'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE', statusCode: 422, nonRetryable: true,
    publicMessage: 'The generated section is missing one or more checks from its authored expected result. Review the expected-result validation details.',
    validation_errors: missing.map(({ id, kind }) => ({ path: `/expected_result/${id}`, keyword: 'authored_outcome', message: `Include a matching awaited ${kind} assertion after the final action.` }))
  });
}

module.exports = { authoredOutcomeRequirements, missingAuthoredOutcomes, assertAuthoredOutcomes, completeDirectNavigationOutcomes,
  signInFormIntent, observedSignInForm, signInControlSource, signInSourceUsesUnsupportedControl,
  bindObservedOutcomeAliases, strengthenScopedButtonAssertions, strengthenScopedVisibleTextAssertions, scopeConfirmedFieldAssertions,
  selectedOptionLabelOutcome, groupedFormContract, groupedFormOutcomes, selectedOptionLabelSource, selectedControlHasInvalidLabelCheck,
  expectsNativeOptionAvailability, observedOptionAvailability, availableOptionOutcomes, availableOptionSource, availableOptionHasVisibilityCheck,
  authoredEditableTextOutcome, editableTextOutcomeSource, editableControlHasValueCheck,
  authoredNavigationContract, preserveAuthoredNavigation };
