const { normalizeParameterKey } = require('@hellotest/platform/backend/src/utils/stepParameterResolution');
const { tokenFor } = require('@hellotest/platform/backend/src/utils/parameterNames');
const { normalizeApiRequest, apiCaptureNames } = require('@hellotest/platform/backend/src/utils/testStepAutomation');

const isUnresolvedBuildValue = value => typeof value === 'string' && /^\[\s*(?:missing|required)\s*:[^\]\r\n]*\]$/i.test(value.trim());

function protectedEnvironmentParameters(environment) {
  return new Set((environment?.variables || []).filter(row => row?.is_secret).map(row => normalizeParameterKey(row.key, 'r')).filter(Boolean));
}

/** Check authored static test/suite inputs, not legacy generated code or run
 * captures that an earlier section may produce. Never generate missing values. */
function missingBuildInputs(steps,resolver,{environment,configuration,requireInteractiveSetup=false}={}){
  const protectedRuntime = new Set([...protectedEnvironmentParameters(environment), ...protectedEnvironmentParameters(configuration)]);
  const empty = new Set(resolver.emptyParameterNames || []);
  const earlierCaptures = new Set();
  let earlierSignIn = false;
  return (Array.isArray(steps)?steps:[]).map(step=>{
    if (step.step_type === 'api') {
      for (const key of apiCaptureNames(normalizeApiRequest(step.api_request))) earlierCaptures.add(key);
      return null;
    }
    const source = [{id:step.id,action:step.action,expected_result:step.expected_result}];
    const data=resolver.buildData({steps:source});
    const privateNames = new Set(data.private_parameter_references || []);
    const defaulted = new Set(data.defaulted_parameter_references || []);
    const referenced = resolver.referencedParameterNames?.(source) || [];
    const isPrecondition = step.phase === 'precondition' || step.group_kind === 'local' && /^preconditions?$/i.test(step.group_name || '');
    const action = String(step.action || '').replace(/<[^>]*>/g, ' ');
    const signsIn = /^\s*(?:(?:Given|When|And)\s+)?(?:(?:I|you|the user|the administrator)\s+)?(?:sign|log)s?\s+in(?:\s+(?:as|using|with|to|successfully)\b|\s*[.!]?\s*$)/i.test(action);
    const requiresExistingSession = requireInteractiveSetup && isPrecondition && !earlierSignIn && !signsIn
      && /\b(?:already\s+(?:authenticated|signed[ -]in|logged[ -]in)|(?:a|an|the)\s+(?:signed[ -]in|logged[ -]in|authenticated)\s+\w+|authenticated\s+session\s+(?:is\s+)?(?:active|required))\b/i.test(action);
    earlierSignIn ||= signsIn;
    const missing=[...new Set([
      ...(data.missing_parameter_references||[]).filter(key=>/^[ts]\./i.test(key) || protectedRuntime.has(key) || requireInteractiveSetup && isPrecondition),
      ...referenced.filter(key=>defaulted.has(key)&&(privateNames.has(key)||requireInteractiveSetup&&(/^[ts]\./i.test(key)||isPrecondition))
        || protectedRuntime.has(key)&&empty.has(key))
    ])].filter(key => !earlierCaptures.has(key));
    if (requiresExistingSession) return {step_id:step.id,dependency_type:'runtime_fixture',
      reason:'This precondition requires an existing signed-in session. The build starts with a fresh browser.',
      required_context:['Add an explicit sign-in precondition with an approved account and its scoped test inputs.'],required_parameters:missing};
    return missing.length?{step_id:step.id,dependency_type:'parameter',reason:'Configure the referenced test inputs before starting browser interaction.',required_context:[],required_parameters:missing}:null;
  }).filter(Boolean);
}

function liveBuildInputBlocker({ references, choiceReferences, deferredNames, defaultedNames, values, privateAvailability }) {
  const keys = new Set([...references, ...choiceReferences].map(key => normalizeParameterKey(key, 't')).filter(Boolean));
  const required = [...keys].filter(key => {
    if (deferredNames.has(key) || defaultedNames.has(key)) return true;
    const availability = privateAvailability[tokenFor(key)];
    if (availability) return availability === 'unavailable';
    const value = values[key];
    return !Object.hasOwn(values, key) || isUnresolvedBuildValue(value);
  });
  if (!required.length) return null;
  const runtimeDependency = required.some(key => deferredNames.has(key));
  return {
    kind: runtimeDependency ? 'runtime_dependency' : 'missing_input',
    reason: runtimeDependency ? 'This section uses data captured by an earlier API step in the complete test run.'
      : 'Configure the named test inputs before this section interacts with the application.',
    required_parameters: required
  };
}
function assertBuildInputs(steps,resolver,context){
  const blocked=missingBuildInputs(steps,resolver,context);
  if(!blocked.length)return;
  throw Object.assign(new Error(blocked.some(step=>step.dependency_type==='runtime_fixture')
    ? 'Automation needs authorized setup before opening the browser. Review the required preconditions and scoped inputs.'
    : 'Automation needs configured test inputs before opening the browser. Review the named parameters under Test Data or the linked manual case.'),{
    code:'AUTOMATION_DEPENDENCY_MISSING',statusCode:422,nonRetryable:true,blocked_steps:blocked,active_step_id:blocked[0].step_id,
    failure_stage:'context',automation_stage:'context',generation_provider_requests:0,browser_actions:0
  });
}

/** Runtime bindings may be produced by earlier work, so the initial static
 * preflight must not require every future capture. At the active section,
 * however, its original authored references must already have a host binding.
 * Model-invented literals cannot substitute for a missing named input. */
function assertCurrentBuildInputs({stepId,parameterReferences=[]},resolver){
  const state=resolver.buildData({steps:[]});
  // parameter_references also advertises unresolved authored names; an
  // advertised name becomes a binding only after it has an actual value,
  // including an explicitly selected empty string.
  const unresolved=new Set(state.missing_parameter_references||[]);
  const available=new Set((state.parameter_references||[]).filter(key=>!unresolved.has(key)));
  const missing=[...new Set(parameterReferences)].filter(key=>!available.has(key));
  if(!missing.length)return;
  const blocked={step_id:stepId,dependency_type:'parameter',reason:'Configure the referenced input or bind its authorized runtime value before this section interacts with the application.',required_context:[],required_parameters:missing};
  throw Object.assign(new Error(`This section needs configured test inputs: ${missing.map(key=>require("../parameters/automationBrowserParameters").parameterReference(key)).join(', ')}. Supply their values or runtime bindings before retrying. Previously saved sections remain in Plan.`),{
    code:'AUTOMATION_DEPENDENCY_MISSING',statusCode:422,nonRetryable:true,blocked_steps:[blocked],active_step_id:stepId,
    failure_stage:'context',automation_stage:'context',current_step_generation_provider_requests:0,current_step_browser_actions:0
  });
}
/**
 * Sample values for inputs a manual case uses but never supplied.
 *
 * "Enter the role name", "type a description" and "fill in the email" are complete instructions to a person: they make
 * something up. A build that stops and asks for `@t.role_name` is asking a human to do what the agent can do. This module
 * proposes a value for the plain business fields a tester would invent, as the same generator templates an author could
 * have written ("QA Record {{randomString:8}}"), so the build, the saved case and every later run agree on them.
 *
 * What it will not invent, because the application cannot accept an invented value:
 *   - credentials and secrets (password, token, one-time code, card or account numbers);
 *   - the identity used to sign in, or any value described as existing, registered or seeded;
 *   - an identifier, code or selection from the application's own data.
 * Those stay named inputs, because the case cannot be performed without a real one.
 */
const SENSITIVE = /password|passwd|secret|token|credential|api.?key|authorization|cookie|session|csrf|xsrf|private.?key|passcode|(?:^|[._ -])pin(?:$|[._ -])|otp|verification|one.?time|cvv|cvc|card.?number|iban|routing|account.?number|ssn/i;
const EXISTING = /\b(?:sign|log)[ -]?in\b|\bauthenticat\w*|\bcredentials?\b|\bexisting\b|\bregistered\b|\bpre[- ]?existing\b|\bseeded\b|\bprovisioned\b|\bknown (?:record|account|user)\b|\btest account\b|\b(?:select|choose|pick|look up|find|search for)\b/i;
const IDENTIFIER = /(?:^|[._ -])(?:id|ids|identifier|uuid|sku|code|key)(?:$|[._ -])/i;

const FIRST_NAME = /\bfirst name\b|\bgiven name\b|\bforename\b/;
const LAST_NAME = /\blast name\b|\bsurname\b|\bfamily name\b/;
const PERSON = /\b(?:full|display|contact|person|employee|customer|author|reporter|owner|manager) name\b|^name$/;

/** A generator template for the field, or null when the field is not one a tester would simply make up. */
function sampleTemplate(reference, evidence = '') {
  const field = String(reference || '').replace(/^[a-z]\./i, '').replace(/[._-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim();
  if (!field || SENSITIVE.test(field) || SENSITIVE.test(reference) || EXISTING.test(evidence) || IDENTIFIER.test(` ${field} `.replace(/ /g, '.'))) return null;
  if (/\be ?mail\b/.test(field)) return 'qa-{{randomString:10}}@example.invalid';
  if (/\b(?:phone|mobile|telephone|cell)\b/.test(field)) return '555{{randomNumber:7}}';
  if (/\buser ?name\b|\blogin( name)?\b|\bhandle\b/.test(field)) return 'qauser{{randomString:8}}';
  if (FIRST_NAME.test(field)) return 'Alex';
  if (LAST_NAME.test(field)) return 'Morgan';
  if (/\b(?:company|organi[sz]ation|employer|business|team|department|group) name\b|^(?:company|organi[sz]ation|employer|business)$/.test(field)) return 'QA Org {{randomString:6}}';
  if (PERSON.test(field) && !/\b(?:role|project|file|sprint|release|suite|module|story|test|rule|policy|report|plan)\b/.test(field)) return 'Alex Morgan';
  if (/(?:^|\s)(?:name|title|label|subject|summary|heading|topic)$/.test(field)) return 'QA Record {{randomString:8}}';
  if (/\b(?:description|comments?|notes?|details|message|reason|remarks?|bio|feedback|body|text)\b/.test(field)) return 'Sample text for functional testing';
  return null;
}

/**
 * The missing `t.` inputs of a case that can be generated, with the template for each.
 * `missing` is the resolver's own list, so values from a Test Data Set, the environment or the case are never shadowed.
 */
function sampleInputs({ missing = [], steps = [], protectedNames = new Set(), captured = new Set() } = {}) {
  const plain = value => String(value || '').replace(/<[^>]*>/g, ' ');
  const result = {};
  for (const reference of new Set(missing)) {
    if (!/^t\./i.test(reference) || protectedNames.has(reference) || captured.has(reference)) continue;
    const bare = reference.slice(2);
    // The clause that uses the field is the evidence for what it is for, so "enter @t.name, then sign in as @t.email" keeps the two apart.
    const mention = new RegExp(`@(?:${reference.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|${bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?![\\w.-])`, 'i');
    const evidence = steps.flatMap(step => [step.action, step.expected_result]).map(plain)
      .flatMap(text => text.split(/[,;\n]+|\.(?=\s|$)|\bthen\b/i)).filter(clause => mention.test(clause)).join(' ');
    const template = sampleTemplate(reference, evidence);
    if (template) result[reference] = template;
  }
  return result;
}


module.exports={missingBuildInputs,assertBuildInputs,assertCurrentBuildInputs,liveBuildInputBlocker,protectedEnvironmentParameters,isUnresolvedBuildValue,sampleTemplate,sampleInputs};
