const { browserStartupDiagnostics } = require('../browser/automationBrowserTransportError');
const { normalizeParameterKey } = require('@hellotest/platform/backend/src/utils/stepParameterResolution');

const safeIdentifier = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value);
const identifiers = values => [...new Set((Array.isArray(values) ? values : []).filter(safeIdentifier))].slice(0, 500);
const hasSavedSections = error => Number(error?.saved_sections) > 0 || identifiers(error?.saved_step_ids).length > 0;
const hasPossibleEffects = error => Boolean(error?.effect_dispatched || error?.outcome_unknown || error?.action_outcome === 'unknown');

function canRestartBuild(error) {
  return !hasPossibleEffects(error) && !hasSavedSections(error)
    && !['inspect_application', 'review_retained_evidence', 'review_manual_coverage'].includes(error?.recovery_action);
}

function canRetryBuildAutomatically(error) {
  return canRestartBuild(error) && !error.nonRetryable && error.retryable !== false
    && !['AI_INSTRUCTION_MISSING', 'AI_FEATURE_UNMAPPED', 'AI_CONFIGURATION_INVALID', 'LLM_QUOTA_EXCEEDED', 'LLM_RATE_LIMIT_REQUEST_TOO_LARGE'].includes(error.code)
    && [408, 425, 429, 500, 502, 503, 504].includes(Number(error.statusCode || error.status));
}

function preserveCommittedBuild(error, { savedStepIds = [], allStepIds = [], result } = {}) {
  if (!Object.isExtensible(error)) return;
  const updates = Array.isArray(result?.step_updates) ? result.step_updates : [];
  const saved = identifiers([...identifiers(error.saved_step_ids), ...savedStepIds, ...updates.map(step => step?.step_id)]);
  if (saved.length) {
    error.saved_step_ids = saved;
    error.saved_sections = Math.max(saved.length, Number(error.saved_sections) || 0);
    error.completed_sections = Math.max(error.saved_sections, Number(error.completed_sections) || 0);
    if (allStepIds.length) {
      error.total_sections = allStepIds.length;
      const savedSet = new Set(saved);
      error.pending_step_ids = allStepIds.filter(id => !savedSet.has(id));
    }
  }
  if (result?.side_effects?.browser_effect_dispatched === true || Number(result?.side_effects?.browser_actions) > 0) error.effect_dispatched = true;
  if (hasPossibleEffects(error) || hasSavedSections(error)) error.nonRetryable = true;
}

function publicLiveValidation(validation) {
  if (!['blocked', 'observed', 'not_run'].includes(validation?.status)) return undefined;
  if (validation.status !== 'blocked') return { status: validation.status };
  const names = Array.isArray(validation.required_parameters) ? validation.required_parameters : [];
  const parameters = [...new Set(names.filter(name => typeof name === 'string' && name.length <= 200)
    .map(name => normalizeParameterKey(name, 'r')).filter(Boolean))].slice(0, 100);
  const kind = ['missing_input', 'runtime_dependency', 'outcome_mismatch', 'application_blocker', 'observation_unavailable'].includes(validation.kind) ? validation.kind : undefined;
  const evidence = (Array.isArray(validation.evidence) ? validation.evidence : []).filter(item => /^native-[1-9]\d{0,5}$/.test(item?.id || '')
    && /^browser_[a-z0-9_]{1,48}$/.test(item.tool || '') && ['observed', 'error'].includes(item.status))
    .slice(0, 3).map(({ id, tool, status }) => ({ id, tool, status }));
  return {
    status: 'blocked', ...(kind ? { kind } : {}),
    ...(typeof validation.reason === 'string' ? { reason: validation.reason.slice(0, 500) } : {}),
    ...(safeIdentifier(validation.stopped_at_step_id) ? { stopped_at_step_id: validation.stopped_at_step_id } : {}),
    ...(Number.isSafeInteger(validation.stopped_at_step_order) ? { stopped_at_step_order: validation.stopped_at_step_order } : {}),
    ...(parameters.length ? { required_parameters: parameters } : {}),
    ...(['parameter', 'runtime_fixture'].includes(validation.dependency_type) ? { dependency_type: validation.dependency_type } : {}),
    ...(evidence.length ? { evidence } : {})
  };
}

function caseBuildFailure(error, { caseId, title, duration } = {}) {
  const incomplete = hasSavedSections(error) || ['AUTOMATION_BUILD_INCOMPLETE', 'AUTOMATION_DEPENDENCY_MISSING'].includes(error.code);
  const recovery = hasPossibleEffects(error) && (error.outcome_unknown || error.action_outcome === 'unknown') ? 'inspect_application'
    : error.recovery_action === 'review_manual_coverage' ? 'review_manual_coverage'
      : !canRestartBuild(error) ? 'review_retained_evidence' : error.recovery_action || 'retry_build';
  const native = error.native_tool_failure;
  const validationErrors = error.code === 'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE' && Array.isArray(error.validation_errors)
    ? error.validation_errors.filter(item => item?.keyword === 'authored_outcome' && /^\/expected_result\/outcome-\d+$/.test(item.path)
      && typeof item.message === 'string').slice(0, 20).map(({ path, keyword, message }) => ({ path, keyword, message: message.slice(0, 240) }))
    : [];
  const message = (typeof error.publicMessage === 'string' && error.publicMessage.trim() || error.message || 'Automation build failed').slice(0, 1200);
  return {
    test_case_id: error.automation_test_case_id || caseId, source_test_case_id: error.source_test_case_id, title,
    status: incomplete ? 'incomplete' : 'failed', message, error: message, code: error.code || null, error_code: error.code || null,
    failure_stage: error.failure_stage || null, duration_ms: duration,
    ...browserStartupDiagnostics(error),
    ...(error.code === 'AUTOMATION_BROWSER_NAVIGATION_HTTP_ERROR' && Number.isInteger(error.http_status) && error.http_status >= 400 && error.http_status <= 599 ? { http_status: error.http_status } : {}),
    active_step_id: error.active_step_id, failed_step_id: error.active_step_id,
    active_manual_step_ids: identifiers(error.active_manual_step_ids || error.manual_step_ids),
    ...(error.recovery_action === 'review_manual_coverage' ? { section_step_ids: identifiers(error.section_step_ids) } : {}),
    saved_sections: Number(error.saved_sections) || 0, saved_step_ids: identifiers(error.saved_step_ids), changes_saved: hasSavedSections(error),
    completed_sections: error.completed_sections, total_sections: error.total_sections, pending_step_ids: identifiers(error.pending_step_ids), blocked_steps: error.blocked_steps,
    effect_dispatched: error.effect_dispatched === true, outcome_unknown: error.outcome_unknown === true || error.action_outcome === 'unknown',
    recovery_action: recovery, retry_safe: canRestartBuild(error) && error.retry_safe !== false,
    ...(validationErrors.length ? { validation_errors: validationErrors } : {}),
    ...(['unknown', 'completed', 'not_attempted'].includes(error.action_outcome) ? { action_outcome: error.action_outcome } : {}),
    ...(native && /^browser_[a-z0-9_]{1,48}$/.test(native.tool) && /^[a-z_]{1,50}$/.test(native.kind) && /^[a-z_]{1,50}$/.test(native.status)
      ? { native_tool_failure: { tool: native.tool, kind: native.kind, status: native.status } } : {})
  };
}

function caseBuildSuccess(result, duration) {
  const liveValidation = publicLiveValidation(result.live_validation || result.browser_evidence?.live_validation);
  const browserEvidence = result.browser_evidence;
  const draftNeedsReview = liveValidation?.status === 'blocked' || ['blocked', 'failed', 'inconclusive'].includes(result.verification?.status);
  return {
    test_case_id: result.test_case_id, source_test_case_id: result.source_test_case_id, title: result.title, status: 'generated',
    outcome_status: draftNeedsReview ? 'draft_needs_review' : 'generated', generated_step_count: result.generated_step_count,
    completion_attempts: result.completion_attempts, verification_status: result.verification_status, verification: result.verification, duration_ms: duration,
    ...(result.automation_status === 'ready' && safeIdentifier(result.artifact_id) ? { artifact_id: result.artifact_id } : {}),
    ...(result.build_engine ? { build_engine: result.build_engine } : {}),
    ...(browserEvidence?.transport === 'upstream_playwright_mcp' ? {
      browser_driver: 'playwright_mcp_upstream', browser_evidence: { transport: browserEvidence.transport, interaction_mode: browserEvidence.interaction_mode,
        observation_count: browserEvidence.observation_count, sections: browserEvidence.sections }
    } : {}),
    ...(liveValidation ? { live_validation: liveValidation } : {})
  };
}

module.exports = { caseBuildFailure, caseBuildSuccess, canRestartBuild, canRetryBuildAutomatically, preserveCommittedBuild };
