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
    ...(evidence.length ? { evidence } : {}),
    ...(validation.needs_decision === true ? { needs_decision: true } : {}),
    ...(publicRoutes(validation.explored_routes).length ? { explored_routes: publicRoutes(validation.explored_routes) } : {}),
    ...(publicNames(validation.completed_form_fields).length ? { completed_form_fields: publicNames(validation.completed_form_fields) } : {}),
    ...(validation.model_asserted === true ? { model_asserted: true } : {}),
    ...(publicQuestions(validation.questions).length ? { questions: publicQuestions(validation.questions) } : {})
  };
}

const INTENT_MODES = ['plan', 'reconcile', 'fidelity'];
const INTENT_RESOLUTIONS = ['proceed', 'use_equivalent', 'decompose', 'explore', 'ask_user', 'blocked', 'fidelity'];
const clip = (value, length) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, length) : '';
const publicNames = names => (Array.isArray(names) ? names : []).filter(name => typeof name === 'string').map(name => clip(name, 80)).filter(Boolean).slice(0, 12);
/** Routes the agent tried (or ranked) when a control was not on the page: bounded plain text, no refs. */
const publicRoutes = routes => (Array.isArray(routes) ? routes : []).slice(0, 3).map((item, index) => ({
  rank: Number.isSafeInteger(item?.rank) && item.rank >= 1 && item.rank <= 9 ? item.rank : index + 1, role: clip(item?.role, 40), name: clip(item?.name, 120),
  action: ['expand', 'open'].includes(item?.action) ? item.action : 'open', ...(clip(item?.rationale, 240) ? { rationale: clip(item.rationale, 240) } : {})
})).filter(item => item.name);
const publicQuestions = questions => (Array.isArray(questions) ? questions : []).slice(0, 3).map((item, index) => ({
  id: /^q[1-9]$/.test(item?.id) ? item.id : `q${index + 1}`, question: clip(item?.question, 300),
  options: (Array.isArray(item?.options) ? item.options : []).slice(0, 4).map(option => ({ label: clip(option?.label, 80), value: clip(option?.value, 120) })).filter(option => option.label)
})).filter(item => item.question);

/** The model's reasoning about wording, granularity and fidelity, projected to bounded plain text for reviewers. */
function publicIntentReview(items) {
  return (Array.isArray(items) ? items : []).slice(0, 60).flatMap(item => {
    if (!INTENT_MODES.includes(item?.mode) || !INTENT_RESOLUTIONS.includes(item.resolution)) return [];
    const equivalents = (Array.isArray(item.equivalents) ? item.equivalents : []).slice(0, 4).map(match => ({
      authored_label: clip(match?.authored_label, 120), name: clip(match?.name, 120), role: clip(match?.role, 40),
      confidence: ['high', 'medium', 'low'].includes(match?.confidence) ? match.confidence : 'low', rationale: clip(match?.rationale, 240)
    })).filter(match => match.authored_label && match.name);
    const gaps = (Array.isArray(item.gaps) ? item.gaps : []).slice(0, 4).map(gap => ({ kind: clip(gap?.kind, 60), detail: clip(gap?.detail, 200) })).filter(gap => gap.kind && gap.detail);
    const substeps = (Array.isArray(item.substeps) ? item.substeps : []).slice(0, 6).map(value => clip(value, 240)).filter(Boolean);
    const questions = publicQuestions(item.questions);
    const alternatives = publicRoutes(item.alternatives);
    if (item.resolution === 'proceed' && !substeps.length) return [];
    return [{
      ...(safeIdentifier(item.step_id) ? { step_id: item.step_id } : {}), ...(Number.isSafeInteger(item.step_order) ? { step_order: item.step_order } : {}),
      mode: item.mode, resolution: item.resolution, ...(equivalents.length ? { equivalents } : {}), ...(substeps.length ? { substeps } : {}),
      ...(questions.length ? { questions } : {}), ...(alternatives.length ? { alternatives } : {}), ...(gaps.length ? { gaps } : {}), ...(clip(item.summary, 400) ? { summary: clip(item.summary, 400) } : {})
    }];
  });
}

const { publicTokenUsage } = require('./automationTokenUsage');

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
    ...(liveValidation ? { live_validation: liveValidation } : {}),
    ...(publicIntentReview(result.intent_review).length ? { intent_review: publicIntentReview(result.intent_review) } : {}),
    ...(publicTokenUsage(result.token_usage) ? { token_usage: publicTokenUsage(result.token_usage) } : {})
  };
}

module.exports = { publicTokenUsage, publicIntentReview, caseBuildFailure, caseBuildSuccess, canRestartBuild, canRetryBuildAutomatically, preserveCommittedBuild };
