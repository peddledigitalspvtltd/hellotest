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
module.exports={missingBuildInputs,assertBuildInputs,assertCurrentBuildInputs,liveBuildInputBlocker,protectedEnvironmentParameters,isUnresolvedBuildValue};
