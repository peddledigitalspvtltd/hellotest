function verificationId(draft) {
  const id = draft?.verification?.verification_id;
  if (!incompleteAutomation(draft) && draft?.verification_status === 'verified' && draft.verification?.status === 'passed'
    && draft.live_validation?.status !== 'blocked'
    && draft.verification.outcome_unknown !== true
    && (!draft.verification.execution_status || draft.verification.execution_status === 'passed')
    && (!draft.execution_evidence || draft.execution_evidence.verification === 'passed')
    && typeof id === 'string' && id.trim()) return id;
}

function preservesSections(authored, generated, completedIds) {
  if (!authored.length || !Array.isArray(generated) || generated.length !== authored.length) return false;
  const text = value => String(value ?? '');
  return authored.every((step, index) => {
    const section = generated[index];
    if (!section || section.id !== step.id || section.step_order !== step.step_order || section.step_type !== step.step_type
      || text(section.action) !== text(step.action) || text(section.expected_result) !== text(step.expected_result)) return false;
    if (completedIds && !completedIds.has(step.id)) return !section.automation_code && !section.automation_instructions;
    if (step.step_type !== 'api') return !completedIds || typeof section.automation_code === 'string' && Boolean(section.automation_code.trim());
    if (!step.api_request && !completedIds) return true;
    const { validateGeneratedApiRequest } = require('@hellotest/platform/backend/src/utils/testStepAutomation');
    try {
      return Boolean(validateGeneratedApiRequest(section.api_request, {
        stepOrder:step.step_order, existingRequest:step.api_request, action:step.action, expectedResult:step.expected_result
      }));
    } catch { return false; }
  });
}

const incompleteAutomation = draft => ['partial','blocked'].includes(draft?.completion_status);

function partialAutomation(draft, authored) {
  if (!incompleteAutomation(draft) || draft.validation?.status !== draft.completion_status || draft.total_sections !== authored.length
    || !Array.isArray(draft.completed_step_ids) || draft.completed_step_ids.length !== draft.completed_sections) return null;
  const completed = new Set(draft.completed_step_ids);
  if (completed.size !== draft.completed_step_ids.length || completed.size >= authored.length
    || (draft.completion_status === 'blocked') !== (completed.size === 0)
    || authored.filter(step => completed.has(step.id)).length !== completed.size
    || !preservesSections(authored, draft.steps, completed)) return null;
  return {
    ...draft,
    draft: undefined,
    executable: null,
    verification: undefined,
    verification_status: 'unverified',
    completed_step_ids: authored.filter(step => completed.has(step.id)).map(step => step.id),
    pending_step_ids: authored.filter(step => !completed.has(step.id)).map(step => step.id),
    steps: draft.steps.map((step,index) => completed.has(step.id) ? step : ({ ...authored[index], automation_code: null, automation_instructions: null }))
  };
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
  if (draft?.review_required === true) return true;
  if (incompleteAutomation(draft)) return true;
  if (draft?.required_inputs?.required_parameters?.length) return true;
  if (draft.verification?.outcome_unknown === true) return true;
  if (draft.execution_evidence) return draft.execution_evidence.verification === 'passed' ? !verificationId(draft)
    : draft.execution_evidence.verification !== 'not_requested';
  return draft.live_validation?.status === 'blocked' || (draft.verification_status === 'verified' && !verificationId(draft))
    || ['failed', 'blocked', 'running'].includes(draft.verification?.status);
}

function pendingVerificationReason(draft) {
  const verification = draft?.verification;
  const evidence = draft?.execution_evidence?.verification;
  const live = draft?.live_validation;
  if (draft?.validation?.status !== 'passed' || incompleteAutomation(draft)
    || draft.review_required || draft.outcome_unknown || draft.reconciliation_required
    || verification?.outcome_unknown || draft.required_inputs?.required_parameters?.length
    || draft.required_inputs?.required_context?.length || live?.required_parameters?.length || live?.required_context?.length
    || draft.blocked_steps?.length || !Array.isArray(draft.steps) || !draft.steps.length
    || !draft.steps.every(step => step?.step_type === 'web' && typeof step.automation_code === 'string' && step.automation_code.trim()
      || step?.step_type === 'api' && typeof step.api_request?.url === 'string' && step.api_request.url.trim())) return null;

  // Only the closed set of pre-execution dispositions can reach the Library
  // automatically while awaiting verification. A failed case, an uncertain
  // action or a bad receipt still needs an explicit review decision.
  if (evidence === 'live_validation_blocked' && live?.status === 'blocked'
    && (!verification || verification.status === 'blocked' && verification.attempts === 0
      && verification.error_code === 'AUTOMATION_LIVE_VALIDATION_BLOCKED')) return 'live_validation_blocked';
  if (evidence === 'unsupported' && !verification
    || evidence === 'blocked' && verification?.status === 'blocked' && verification.attempts === 0
      && verification.error_code === 'AUTOMATION_VERIFICATION_UNSUPPORTED') return 'isolated_verification_unsupported';
  return null;
}

module.exports = { verificationId, preservesSections, incompleteAutomation, partialAutomation, mergeSyntheticInputs, executionEvidence, needsExecutionReview, pendingVerificationReason };
