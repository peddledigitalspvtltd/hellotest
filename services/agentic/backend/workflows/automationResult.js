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
    return section && section.id === step.id && section.step_order === step.step_order && section.step_type === step.step_type
      && text(section.action) === text(step.action) && text(section.expected_result) === text(step.expected_result);
  });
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

module.exports = { verificationId, preservesSections, executionEvidence, needsExecutionReview };
