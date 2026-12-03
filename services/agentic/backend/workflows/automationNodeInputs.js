const { normalizeAutomationStartUrl } = require('@hellotest/platform/backend/src/utils/automationStartUrl');
const { resolveAutomationDraftSteps } = require('@hellotest/platform/backend/src/utils/automationCaseType');
const { normalizeRichText } = require('@hellotest/platform/backend/src/utils/testStepAutomation');
const { normalizeParameterKey, normalizeParameterLayer } = require('@hellotest/platform/backend/src/utils/stepParameterResolution');
const { referenceKey, referencedParameterNames, parameterReference, createBrowserParameterResolver } = require('@hellotest/automation/parameters');
const { fail } = require('./endpointPolicy');

const SENSITIVE = /password|passwd|secret|token|credential|api.?key|authorization|cookie|session|csrf|xsrf|private.?key|connection.?string|passcode|(?:^|[._ -])pin(?:$|[._ -])|otp|verification.?code|one.?time.?code/i;
function checkedStartUrl(value) {
  const href = normalizeAutomationStartUrl(value, { required: false });
  if (!href) return null;
  const url = new URL(href);
  const fragment = url.hash.slice(1).split('?').at(-1);
  const names = [...url.searchParams.keys(), ...new URLSearchParams(fragment).keys()];
  if (names.some(name => SENSITIVE.test(name) || /^(?:signature|x-amz-signature|x-goog-signature)$/i.test(name))) {
    throw Object.assign(fail('Keep credentials and signed tokens out of the Automation URL. Use a protected credential or parameter.', 422), { code: 'AUTOMATION_START_URL_INVALID' });
  }
  return href;
}
const manualCaseSource = data => data?.artifactTask === 'automation-engineer' && data.automationSource === 'manual_case';
const validId = value => typeof value === 'string' && /^[\w-]{1,160}$/.test(value);
function manualCaseId(data, payload) {
  const value = data.automationManualCaseId || payload?.manual_test_case_id;
  if (!validId(value)) throw Object.assign(fail('Select a saved manual Test Case or supply its ID as manual_test_case_id in the workflow input.', 422), {code:'AUTOMATION_MANUAL_CASE_REQUIRED'});
  return value;
}
function checkManualInput(run, node) {
  const payload = run.input_payload || {};
  if (!run.app_type_id) throw fail('Select a workflow application for the manual Test Case.', 422);
  if (payload.project_id && payload.project_id !== run.project_id || payload.app_type_id && payload.app_type_id !== run.app_type_id) {
    throw fail('The trigger project and application must match the workflow scope.', 403);
  }
  if (Object.hasOwn(payload,'integration_id') && !validId(payload.integration_id)) throw fail('Supply a valid model integration ID or omit integration_id.', 422);
  return manualCaseId(node.data,payload);
}
function parameterData(value) {
  if (value == null || value === '') return {};
  if (typeof value === 'string') {
    if (Buffer.byteLength(value) > 16384) throw fail('Automation data is limited to 16 KB.', 422);
    try { value = JSON.parse(value); } catch { throw fail('Automation data must be a valid JSON object.', 422); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 100
    || Buffer.byteLength(JSON.stringify(value)) > 16384) throw fail('Supply an Automation data JSON object with up to 100 parameters and 16 KB.', 422);
  const check = (entry, key = '', depth = 0) => {
    if (depth > 12) throw fail('Automation data supports up to 12 nested levels.',422);
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw fail('Automation data contains a reserved parameter name.', 422);
    if (SENSITIVE.test(key) && entry != null && entry !== '' && !(typeof entry === 'string' && referenceKey(entry))) {
      throw fail('Use the protected Password credential or a parameter reference for sensitive Automation data.', 422);
    }
    if (typeof entry === 'string' && /^\s*[\[{]/.test(entry)) {
      let nested;try { nested=JSON.parse(entry); } catch { /* Literal non-JSON strings stay literal data. */ }
      if (nested && typeof nested === 'object') check(nested,'',depth+1);
    }
    if (entry && typeof entry === 'object') for (const [name, item] of Object.entries(entry)) check(item, name, depth + 1);
  };
  check(value);
  return normalizeParameterLayer(Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    item && typeof item === 'object' ? JSON.stringify(item) : String(item ?? '')])), 't');
}
function validateNodeOptions(data = {}) {
  const runtime = data.automationRuntime ?? 'auto';
  if (!['auto', 'web', 'api'].includes(runtime)) throw fail('Choose automatic, web or API automation.', 422);
  const browserMode = data.automationBrowserMode ?? (data.inspectBrowser === false ? 'offline' : 'read_only');
  if (data.automationSource != null && !['sprint', 'manual_case'].includes(data.automationSource)) throw fail('Choose Sprint Test Case or a saved manual Test Case as the automation source.', 422);
  if (data.automationManualCaseId && !validId(data.automationManualCaseId)) throw fail('Select a valid manual Test Case.', 422);
  if (!['perform_steps', 'read_only', 'offline'].includes(browserMode)) throw fail('Choose perform steps, read-only inspection or offline generation for Automation Engineer.', 422);
  const verificationChoice = data.automationVerificationMode || 'generate_only';
  if (!['generate_only', 'verify', 'verify_repair', 'verify_cli'].includes(verificationChoice)) throw fail('Choose whether to run the generated automation.', 422);
  const verificationMode = verificationChoice === 'verify_cli' ? 'verify' : verificationChoice;
  const verificationDriver = runtime !== 'api' && verificationChoice === 'verify_cli' ? 'playwright_test_cli' : 'native';
  if (runtime !== 'api' && verificationMode !== 'generate_only' && (browserMode !== 'perform_steps' || !data.testEnvironmentId)) throw fail('Running generated automation requires Perform the test steps and a selected Test Environment.', 422);
  if (data.automationPassword != null && data.automationPassword !== '') throw fail('Store the Automation password in a protected credential and select it on the node.', 422);
  if (data.automationUsername != null && (typeof data.automationUsername !== 'string' || data.automationUsername.length > 255 || /[\r\n]/.test(data.automationUsername))) throw fail('Supply an Automation username of up to 255 characters without line breaks.', 422);
  if (data.automationCredentialId && (typeof data.automationCredentialId !== 'string' || !/^[\w-]{1,160}$/.test(data.automationCredentialId))) throw fail('Select a protected Automation credential.', 422);
  if (data.testEnvironmentId && (typeof data.testEnvironmentId !== 'string' || !/^[\w-]{1,160}$/.test(data.testEnvironmentId))) throw fail('Select a valid Test Environment.', 422);
  const startUrl = checkedStartUrl(data.automationStartUrl);
  return { startUrl, runtime, browserMode: runtime === 'api' ? 'offline' : browserMode,
    verificationMode: runtime === 'api' ? 'generate_only' : verificationMode, requestedVerification: verificationMode,
    verificationDriver, values: parameterData(data.automationData), username: data.automationUsername,
    credentialId: data.automationCredentialId || null, testEnvironmentId: data.testEnvironmentId || null };
}

function caseRuntime(draft, appTypeKind, options, { allowBrief = false } = {}) {
  const nativeSteps = resolveAutomationDraftSteps(draft, draft.steps, { appTypeKind }).steps;
  const brief = (normalizeRichText(draft.description) || '').replace(/<[^>]+>/g, ' ').trim();
  const briefRuntime = allowBrief && !nativeSteps.length && draft.authoring_mode !== 'gherkin' && !draft.gherkin_document
    && brief.length <= 3500 && (brief.match(/[\p{L}\p{N}]+/gu) || []).length >= 6
    ? (options.runtime === 'auto' ? appTypeKind : options.runtime) : null;
  if (allowBrief && !nativeSteps.length && !['web','api'].includes(briefRuntime)) {
    throw Object.assign(fail('Supply authored steps, or describe the intended behavior and expected result for a Web or API Test Case.',422),
      {code:'AUTOMATION_CASE_STEPS_INVALID',effect_dispatched:false,outcome_unknown:false});
  }
  const hasWeb = briefRuntime === 'web' || nativeSteps.some(step => step.step_type === 'web');
  let reason;
  if (options.runtime === 'api' && briefRuntime !== 'api' && (!nativeSteps.length || nativeSteps.some(step => step.step_type !== 'api'))) {
    reason = 'API Automation Agent requires a manual case with API steps only.';
  } else if (options.runtime === 'web' && (!hasWeb || nativeSteps.some(step => !['web', 'api'].includes(step.step_type)))) {
    reason = 'Web Automation Agent requires a manual case with browser steps. The case can also include API steps.';
  }
  if (reason) throw Object.assign(fail(reason, 422), {
    code: 'AUTOMATION_NODE_RUNTIME_MISMATCH', effect_dispatched: false, outcome_unknown: false,
    blocked_steps: [{ reason, required_context: ['Select the matching Automation Agent or choose automatic runtime selection.'] }]
  });
  const interactive = hasWeb && options.browserMode === 'perform_steps';
  const verificationMode = interactive && nativeSteps.every(step => step.step_type === 'web') ? options.verificationMode : 'generate_only';
  return { nativeSteps, briefRuntime, hasWeb, interactive, inspectBrowser: hasWeb && options.browserMode !== 'offline',
    verificationMode, requestedVerification: options.requestedVerification,
    verificationDriver: verificationMode !== 'generate_only' ? options.verificationDriver : 'native' };
}

// Credential authority is scoped to the application origin and checked again
// immediately before each case. Only its opaque ID enters a workflow snapshot.
async function selectedEnvironment({ run, node, user, access, options = validateNodeOptions(node.data) }) {
  if (options.testEnvironmentId) {
    await access(user, run.project_id, ['environment.view']);
    let environment;
    try { environment = await require('@hellotest/testing/backend/services/testEnvironment.service').getTestEnvironment(options.testEnvironmentId); }
    catch (error) {
      if (/^Test environment not found$/i.test(error?.message || '')) throw Object.assign(fail('The selected Test Environment is no longer available. Choose another environment.', 404), { code: 'AUTOMATION_ENVIRONMENT_UNAVAILABLE' });
      throw error;
    }
    if (environment.project_id !== run.project_id || environment.app_type_id && environment.app_type_id !== run.app_type_id) {
      throw fail('The selected Test Environment must belong to this workflow project and application.', 403);
    }
    return environment;
  }
  return null;
}
// Environment reads expose secret-presence metadata, never stored secrets.
// Keep the names available for preflight while the native builder owns actual
// protected-value resolution immediately before browser dispatch.
function environmentParameterNames(environment) {
  return Object.keys(normalizeParameterLayer(Object.fromEntries((environment?.variables || [])
    .filter(row => row && (!row.is_secret || row.has_stored_value === true || Boolean(row.value)))
    .map(row => [row.key, ''])), 'r'));
}
function environmentPrivateParameterNames(environment) {
  return Object.keys(normalizeParameterLayer(Object.fromEntries((environment?.variables || [])
    .filter(row => row && (row.is_secret || SENSITIVE.test(row.key)) && (!row.is_secret || row.has_stored_value === true || Boolean(row.value)))
    .map(row => [row.key, ''])), 'r'));
}
async function resolveNodeInputs({ run, node, user, access, startUrlFallback }) {
  const options = validateNodeOptions(node.data);
  const values = options.testEnvironmentId ? Object.fromEntries(Object.entries(options.values)
    .filter(([name, value]) => name.startsWith('t.') && !SENSITIVE.test(name) && !referenceKey(value))) : { ...options.values };
  const privateValues = {};
  if (options.testEnvironmentId && Object.keys(values).length) await access(user, run.project_id, ['data.view']);
  const environment = await selectedEnvironment({ run, node, user, access, options });
  const configuredStartUrl = Object.hasOwn(node.data || {},'automationStartUrl') ? options.startUrl
    : checkedStartUrl(run.input_payload?.automation_start_url);
  const startUrl = checkedStartUrl(environment?.base_url) || configuredStartUrl || checkedStartUrl(startUrlFallback);
  if (!options.testEnvironmentId && options.username != null && options.username !== '') values['t.username'] = options.username;
  if (!options.testEnvironmentId && options.credentialId) {
    await access(user, run.project_id, ['automation.build', 'automation.code.view', 'data.view']);
    if (!startUrl) throw fail('Supply the application URL before using a protected Automation credential.', 422);
    const { connection } = await require('./connections').resolve(options.credentialId, run.project_id, startUrl, 'http');
    if (!connection || connection.authType !== 'basic' || connection.enabled === false) throw fail('Choose a protected HTTP Basic credential for the application URL.', 422);
    if (connection.secretEnv && !/^AGENTIC_SECRET_[A-Z0-9_]+$/.test(connection.secretEnv)) throw fail('The protected Automation secret reference is invalid.', 503);
    // Managed Basic credentials use the HTTP contract username:password,
    // including environment references. A colon inside the password is data.
    const credential = connection.secretEnv ? process.env[connection.secretEnv] : require('./connectionSettings').credential(connection);
    const separator = typeof credential === 'string' ? credential.indexOf(':') : -1;
    if (separator < 1 || /[\r\n]/.test(credential)) throw fail('The protected Automation Basic credential must contain username:password. Update it in Settings.', 503);
    const password = credential.slice(separator + 1), credentialUsername = credential.slice(0,separator);
    privateValues['t.password'] = password;
    if (!Object.hasOwn(values, 't.username')) values['t.username'] = credentialUsername;
  }
  return { startUrl, runtime: options.runtime, browserMode: options.browserMode, verificationMode: options.verificationMode,
    requestedVerification: options.requestedVerification, verificationDriver: options.verificationDriver, values, privateValues, credentialId: options.testEnvironmentId ? null : options.credentialId, testEnvironmentId: options.testEnvironmentId,
    environmentParameterNames: environmentParameterNames(environment), environmentPrivateParameterNames: environmentPrivateParameterNames(environment) };
}

function storyStartUrl(story) {
  const criteria = story?.acceptance_criteria ?? story?.acceptanceCriteria ?? story?.additional_fields?.acceptance_criteria;
  const criterionText = item => typeof item === 'string' ? item : item && typeof item === 'object' && !Array.isArray(item)
    ? [item.text, item.description, item.title].filter(value => typeof value === 'string').join('\n') : '';
  const source = [story?.title, story?.description, ...(Array.isArray(criteria) ? criteria.map(criterionText) : [criterionText(criteria)])]
    .filter(value => typeof value === 'string').join('\n').replace(/<[^>]*>/g, ' ').replace(/&amp;/gi, '&');
  const candidates = [...source.matchAll(/https?:\/\/[^\s<>"']+/gi)].map(match => match[0]
    .replace(/[),.;!?\]}]+$/g, '')).filter(Boolean);
  const urls = new Map();
  for (const candidate of candidates) {
    try {
      const normalized = checkedStartUrl(candidate);
      if (normalized) urls.set(normalized, normalized);
    } catch { /* Invalid or credential-bearing Story links are not execution targets. */ }
  }
  return urls.size === 1 ? urls.values().next().value : null;
}

function authoredBrowserStartUrl(steps = []) {
  for (const step of steps) {
    if (step.api_request || ![undefined, null, '', 'manual', 'web'].includes(step.step_type)) continue;
    const text = (normalizeRichText(step.action) || '').replace(/<br\s*\/?\s*>|<\/(?:p|div|li)>/gi,'\n').replace(/<[^>]+>/g,' ').replace(/&amp;/gi,'&');
    const navigation = text.split(/\r?\n/).find(line => /^\s*(?:(?:given|when|and)\s+)?(?:(?:i|we|the (?:user|tester))\s+)?(?:open|visit|navigate to|go to|browse to)\s+/i.test(line));
    if (!navigation) continue;
    const addresses = [...navigation.matchAll(/https?:\/\/[^\s<>"']+/gi)];
    if (addresses.length > 1) return null;
    if (addresses.length === 1) {
      try { return checkedStartUrl(addresses[0][0].replace(/[),.;!?\]}]+$/g, '')); }
      catch { return null; }
    }
  }
  return null;
}

async function resolveCaseNodeInputs({ run, node, user, access, story, steps }) {
  return resolveNodeInputs({ run, node, user, access, startUrlFallback: authoredBrowserStartUrl(steps) || storyStartUrl(story) });
}

// Remap authored reference lexemes once. Parameter values stay literal at run
// time; storing "@r.password" as the value of t.password would type that text.
function bindDraftParameters(draft, steps, bindings = {}, legacyBindings = {}) {
  const rewrite = value => {
    if (typeof value === 'string') return value.replace(/\bparams\s*\[\s*(["'])(?:\\.|[^\\\r\n])*?\1\s*\]|(?<![A-Za-z0-9_])@(?:(t|s|r)\.)?(\[(?:\\.|[^\\\]\r\n])+\]|[A-Za-z][A-Za-z0-9_-]*)/gi,
      match => {
        const name = referenceKey(match);
        const legacy = match.startsWith('@') && !/^@[tsr]\./i.test(match) ? legacyBindings[name] : null;
        const target = bindings[legacy || name] || legacy;
        return target ? match.startsWith('@') ? parameterReference(target) : `params[${JSON.stringify(target)}]` : match;
      });
    if (Array.isArray(value)) return value.map(rewrite);
    return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewrite(item)])) : value;
  };
  const parameterValues = Object.fromEntries(Object.entries(draft.parameter_values || {}).filter(([name]) => !Object.hasOwn(bindings, normalizeParameterKey(name, 't'))));
  const mappedSteps = steps.map(step => ({ ...step, action: rewrite(step.action), expected_result: rewrite(step.expected_result),
    ...(step.api_request ? { api_request: rewrite(step.api_request) } : {}) }));
  return { ...draft, parameter_values: parameterValues, steps: mappedSteps,
    ...(draft.gherkin_document ? { gherkin_document: rewrite(draft.gherkin_document) } : {}),
    test_data_options: { ...(draft.test_data_options || {}), private_parameter_names: [...new Set((draft.test_data_options?.private_parameter_names || []).map(name => bindings[name] || name))] } };
}

function caseInputs(draft, steps, inputs) {
  const missingMarker = value => typeof value === 'string' && /^\[\s*(?:missing|required)\s*:[^\]\r\n]*\]$/i.test(value.trim());
  const authoredValues = normalizeParameterLayer(draft.parameter_values, 't');
  // Node data and credentials fill gaps. An authored blank can exercise a
  // negative case and retains the same precedence as any other case value.
  const fillsGap = ([key]) => !Object.hasOwn(authoredValues, key) || missingMarker(authoredValues[key]);
  const nodeValues = Object.fromEntries(Object.entries(inputs.values || {}).filter(fillsGap));
  const privateValues = Object.fromEntries(Object.entries(inputs.privateValues || {}).filter(fillsGap));
  const storedValues = Object.fromEntries(Object.entries(draft.parameter_values || {})
    .filter(([name]) => !Object.hasOwn(nodeValues, normalizeParameterKey(name, 't')) && !Object.hasOwn(privateValues, normalizeParameterKey(name, 't'))));
  let parameterValues = { ...storedValues, ...nodeValues };
  const normalizedValues = normalizeParameterLayer(parameterValues, 't');
  const environmentNames = new Set(inputs.environmentParameterNames || []);
  const environmentPrivateNames = new Set(inputs.environmentPrivateParameterNames || [...environmentNames].filter(name => SENSITIVE.test(name)));
  const bindings = {};
  for (const key of new Set([...Object.keys(normalizedValues), ...referencedParameterNames(steps)])) {
    if (!key.startsWith('t.') || Object.hasOwn(normalizedValues, key) && !missingMarker(normalizedValues[key])) continue;
    const environmentKey = `r.${key.slice(2)}`;
    if (environmentNames.has(environmentKey)) bindings[key] = environmentKey;
  }
  const boundDraft = bindDraftParameters({ ...draft, parameter_values: parameterValues }, steps, bindings);
  const declaredValues = boundDraft.parameter_values;
  parameterValues = Object.fromEntries(Object.entries(declaredValues).filter(([,value])=>!missingMarker(value)));
  steps = boundDraft.steps;
  const runtimeValues = { ...parameterValues, ...privateValues };
  const privateNames = [...new Set([...(boundDraft.test_data_options?.private_parameter_names || []), ...Object.keys(privateValues), ...environmentPrivateNames])];
  const environmentMetadata = { variables: [...environmentNames].map(key => ({ key, value: '', is_secret: environmentPrivateNames.has(key) })) };
  const resolver = createBrowserParameterResolver({ testCase: boundDraft, caseValues: runtimeValues, environment: environmentMetadata, privateParameterNames: privateNames, steps, materialize: false });
  const normalizedBoundValues = normalizeParameterLayer(parameterValues, 't');
  const privateParameterNames = new Set(resolver.privateParameterNames);
  // The builder freezes generator samples for the observed execution. The
  // Library draft keeps its public authored values and reusable templates.
  const publicParameterValues = Object.fromEntries(Object.entries(normalizedBoundValues)
    .filter(([key, value]) => value === '' || !privateParameterNames.has(key))
    .map(([key, value]) => [key, resolver.projectPrivateText(value, { preserveReferences: true })]));
  return { draft: { ...boundDraft, parameter_values: parameterValues, test_data_options: { ...(boundDraft.test_data_options || {}), private_parameter_names: privateNames,
    ...(inputs.testEnvironmentId ? { test_environment_id: inputs.testEnvironmentId } : {}) },
    automation_start_url: inputs.startUrl || draft.automation_start_url || undefined, steps,
    ...(inputs.testEnvironmentId ? { test_environment_id: inputs.testEnvironmentId } : {}) },
    runtimeValues: privateValues,
    // The source classifier sees actual protected availability without copying
    // those values into the durable draft or its lineage fingerprint.
    inputDraft: { ...boundDraft, parameter_values: { ...declaredValues, ...privateValues }, steps },
    availableParameterNames: [...environmentNames],
    project: value => typeof value === 'string' ? resolver.projectPrivateText(value, { preserveReferences: true }) : JSON.parse(resolver.projectPrivateText(JSON.stringify(value), { preserveReferences: true })),
    redactError: error => {
      resolver.redactError(error);
      for (const key of ['publicMessage','blocked_steps','validation_feedback']) if (error[key] != null) {
        error[key] = typeof error[key] === 'string' ? resolver.projectPrivateText(error[key])
          : JSON.parse(resolver.projectPrivateText(JSON.stringify(error[key])));
      }
      return error;
    },
    publicInputs: { parameter_values: publicParameterValues,
      private_parameter_references: privateNames,
      ...(Object.keys(bindings).length ? { test_environment_parameter_bindings: bindings } : {}),
      ...(inputs.credentialId ? { credential_id: inputs.credentialId, credential_origin: new URL(inputs.startUrl).origin } : {}) }
  };
}
module.exports = { validateNodeOptions, caseRuntime, manualCaseSource, checkManualInput, resolveNodeInputs, resolveCaseNodeInputs, selectedEnvironment, environmentParameterNames, storyStartUrl, authoredBrowserStartUrl, caseInputs, bindDraftParameters, parameterData };
