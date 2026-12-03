const { collectCaseParameterNames, tokenFor } = require('@hellotest/platform/backend/src/utils/parameterNames');
const { normalizeParameterKey } = require('@hellotest/platform/backend/src/utils/stepParameterResolution');
const { parseJsonValue, normalizeApiRequest, apiCaptureNames } = require('@hellotest/platform/backend/src/utils/testStepAutomation');
const { authoredApiIntent } = require('./automationApiIntent');

function references(value, { scopedOnly = false } = {}) {
  const names = new Set();
  const visit = item => {
    if (typeof item === 'string') for (const name of collectCaseParameterNames({}, [{action:item}], {scopedOnly})) names.add(name);
    else if (Array.isArray(item)) item.forEach(visit);
    else if (item && typeof item === 'object') Object.values(item).forEach(visit);
  };
  visit(value);
  return names;
}

function authoredBindings(value, supplied, structured) {
  const bindings = structured ? references(value, { scopedOnly: true }) : new Set();
  for (const name of references(value)) if (supplied.has(name)) bindings.add(name);
  return bindings;
}

function apiParameterBindingContext(step, parameterValues) {
  const supplied = new Set(Object.keys(parameterValues || {}).map(name=>normalizeParameterKey(name,'t')));
  const bound = (value, structured = false) => [...authoredBindings(value, supplied, structured)].map(tokenFor).sort();
  const request = parseJsonValue(step.api_request, {}) || {};
  return { action:bound(step.action), expected_result:bound(step.expected_result), api_request:{
    url:bound(request.url,true),body:bound(request.body,true),authentication_headers_query_cookies:bound({headers:request.headers,query_params:request.query_params,cookies:request.cookies,auth:request.auth},true)
  } };
}

/** Require source-owned input references on their corresponding executable
 * surfaces. A current literal value cannot replace a mutable test binding. */
function assertApiParameterBindings(step, request, parameterValues) {
  const supplied = new Set(Object.keys(parameterValues || {}).map(name=>normalizeParameterKey(name,'t')));
  const original = parseJsonValue(step.api_request, {}) || {};
  const headerContext = value => ({headers:value.headers,query_params:value.query_params,cookies:value.cookies,auth:value.auth});
  const groups = [
    ['URL', original.url, request.url, true],
    ['body', original.body, request.body, true],
    ['authentication, headers, query or cookies', headerContext(original), headerContext(request), true],
    ['request action', step.action, request],
    ['expected-result assertions', step.expected_result, request.validations]
  ];
  // An explicitly authored capture is an output. Its token is required by
  // the capture contract, rather than as a value consumed by an assertion.
  const outputs = new Set(authoredApiIntent(step).captures.map(capture => normalizeParameterKey(capture.parameter, 'r')));
  const missing = [];
  for (const [field, source, output, structured] of groups) {
    const actual = references(output);
    const explicitInputs = structured ? references(source, {scopedOnly:true}) : new Set();
    const explicitOutput = explicitInputs.size ? references(output, {scopedOnly:true}) : new Set();
    for (const name of authoredBindings(source, supplied, structured)) {
      if (field === 'expected-result assertions' && outputs.has(name)) continue;
      if (!(explicitInputs.has(name) ? explicitOutput : actual).has(name)) missing.push({field,parameter_reference:tokenFor(name)});
    }
  }
  if (!missing.length) return;
  throw Object.assign(new Error(`Step ${step.step_order || 1} dropped mutable test parameter bindings. Preserve ${missing.map(item=>`${item.parameter_reference} in ${item.field}`).join('; ')}. Use the exact scoped references instead of their current literal values.`), {
    statusCode:422,code:'AUTOMATION_API_PARAMETER_BINDING_DROPPED',missing_parameter_bindings:missing
  });
}

function priorApiCaptureNames(step, completedUpdates = [], earlier = []) {
  return [...new Set([...earlier, ...completedUpdates
    .filter(update => update.api_request && Number(update.step?.step_order) < Number(step.step_order))
    .flatMap(update => apiCaptureNames(update.api_request))])];
}

function apiCaptureContext(step, names) {
  const referenced = references({ action:step.action, expected_result:step.expected_result, api_request:normalizeApiRequest(step.api_request) }, { scopedOnly:true });
  for (const key of step.parameter_references || []) referenced.add(normalizeParameterKey(key, 't'));
  const bindings = names.filter(name => referenced.has(name));
  return bindings.length ? {
    references:bindings.map(tokenFor), availability:'test_run_only',
    instruction:'Use these exact references for earlier API response captures. Their values are unavailable during generation.'
  } : undefined;
}

function assertApiCaptureDependencies(step, request, plan, earlier) {
  const outputs = apiCaptureNames(request);
  const fail = message => { throw Object.assign(new Error(`Step ${step.step_order || 1}: ${message}`), {
    code:'AUTOMATION_API_CAPTURE_DEPENDENCY_INVALID', statusCode:422
  }); };
  if (new Set(outputs).size !== outputs.length) fail('Each response capture needs a distinct output parameter within this request.');
  const produced = new Set(outputs);
  for (const section of plan) {
    if (section.step_type !== 'api' && !normalizeApiRequest(section.api_request)?.url) continue;
    for (const name of apiCaptureNames(normalizeApiRequest(section.api_request))) produced.add(name);
    for (const {parameter} of authoredApiIntent(section).captures) produced.add(normalizeParameterKey(parameter, 'r'));
  }
  const { captures, ...inputs } = request;
  for (const name of references(inputs, { scopedOnly:true })) {
    if (produced.has(name) && !earlier.includes(name)) fail(`${tokenFor(name)} must be captured by an earlier API section before it can be used in this request or its assertions.`);
  }
}

module.exports = { assertApiParameterBindings, apiParameterBindingContext, priorApiCaptureNames, apiCaptureContext, assertApiCaptureDependencies };
