function verificationId(draft) {
  const id = draft?.verification?.verification_id;
  if (draft?.verification_status === 'verified' && draft.verification?.status === 'passed'
    && draft.live_validation?.status !== 'blocked'
    && draft.verification.outcome_unknown !== true
    && (!draft.execution_evidence || draft.execution_evidence.verification === 'passed')
    && typeof id === 'string' && id.trim()) return id;
}

function preservesSections(authored, generated) {
  if (!authored.length || !Array.isArray(generated) || generated.length !== authored.length) return false;
  const text = value => String(value ?? '');
  return authored.every((step, index) => {
    const section = generated[index];
    if (!section || section.id !== step.id || section.step_order !== step.step_order || section.step_type !== step.step_type
      || text(section.action) !== text(step.action) || text(section.expected_result) !== text(step.expected_result)) return false;
    if (step.step_type !== 'api' || !step.api_request) return true;
    const { validateGeneratedApiRequest } = require('@hellotest/platform/backend/src/utils/testStepAutomation');
    try {
      return Boolean(validateGeneratedApiRequest(section.api_request, {
        stepOrder:step.step_order, existingRequest:step.api_request, action:step.action, expectedResult:step.expected_result
      }));
    } catch { return false; }
  });
}

function mergeSyntheticInputs(draft, supplied) {
  const parameterValues = { ...supplied.publicInputs.parameter_values };
  const provenance = [];
  if (!Array.isArray(draft.synthetic_test_data) || !draft.synthetic_test_data.length) return { parameterValues, provenance };
  const { normalizeParameterLayer } = require('@hellotest/platform/backend/src/utils/stepParameterResolution');
  const { apiCaptureNames, normalizeApiRequest } = require('@hellotest/platform/backend/src/utils/testStepAutomation');
  const { isSafeSyntheticAlias } = require('@hellotest/automation/parameters');
  const reserved = new Set([
    ...Object.keys(normalizeParameterLayer(supplied.draft.parameter_values || {}, 't')),
    ...Object.keys(normalizeParameterLayer(supplied.runtimeValues || {}, 't')),
    ...supplied.availableParameterNames,
    ...supplied.publicInputs.private_parameter_references,
    ...(draft.parameter_bindings?.private_parameter_references || []),
    ...draft.steps.flatMap(step => step.step_type === 'api' ? apiCaptureNames(normalizeApiRequest(step.api_request)) : [])
  ]);
  for (const entry of draft.synthetic_test_data) {
    const key = entry?.parameter;
    if (entry?.source !== 'safe_synthetic_alias' || reserved.has(key) || Object.hasOwn(parameterValues, key)
      || !Object.hasOwn(draft.parameter_values || {}, key) || !isSafeSyntheticAlias(key, draft.parameter_values[key])) continue;
    parameterValues[key] = draft.parameter_values[key];
    provenance.push({ parameter: key, source: 'safe_synthetic_alias' });
  }
  return { parameterValues, provenance };
}

function executionEvidence(draft, { inspect_browser, allow_browser_actions, verification_mode, verification_driver,
  requestedVerification, sourceFingerprint }) {
  const receipt = draft.verification;
  const verify = ['verify', 'verify_repair'].includes(verification_mode);
  const grounding = draft.live_validation?.status === 'blocked' ? 'blocked'
    : allow_browser_actions && draft.live_validation?.status === 'observed' ? 'observed'
      : inspect_browser && !allow_browser_actions && draft.live_validation?.status === 'not_run' ? 'entry_inspected' : 'not_established';
  let verification = 'not_requested';
  if (grounding === 'blocked') verification = 'live_validation_blocked';
  else if (verificationId(draft)) {
    const matches = verify && receipt.mode === verification_mode && receipt.execution_driver === verification_driver
      && receipt.phase === 'complete' && receipt.execution_status === 'passed' && receipt.browser === 'chromium'
      && Number.isSafeInteger(receipt.assertion_count) && receipt.assertion_count > 0
      && sourceFingerprint && receipt.source_fingerprint === sourceFingerprint;
    verification = matches ? 'passed' : 'receipt_mismatch';
  } else if (receipt?.status === 'failed') verification = 'failed';
  else if (receipt?.status === 'blocked') verification = 'blocked';
  else if (draft.verification_status === 'verified' || verify) verification = 'receipt_missing';
  else if (['verify', 'verify_repair'].includes(requestedVerification)) verification = 'unsupported';
  return { grounding, verification };
}

function needsExecutionReview(draft) {
  if (draft.verification?.outcome_unknown === true) return true;
  if (draft.execution_evidence) return draft.execution_evidence.verification === 'passed' ? !verificationId(draft)
    : draft.execution_evidence.verification !== 'not_requested';
  return draft.live_validation?.status === 'blocked' || (draft.verification_status === 'verified' && !verificationId(draft))
    || ['failed', 'blocked', 'running'].includes(draft.verification?.status);
}

module.exports = { verificationId, preservesSections, mergeSyntheticInputs, executionEvidence, needsExecutionReview };
