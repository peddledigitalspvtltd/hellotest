const envelopeSteps = envelope => [...(envelope.steps || []), ...(envelope.hooks || []).flatMap(hook => hook.steps || [])];
const usesRecordedWaits = source => typeof source === 'string' && /\bweb\s*\.\s*waitForRecorded(?:Target|Readiness)\s*\(/.test(source);
const usesRecordedLocators = source => typeof source === 'string' && /\bweb\s*\.\s*resolveRecordedTarget\s*\(/.test(source);
const usesRecordedPopupClose = source => typeof source === 'string' && /\bweb\s*\.\s*waitForCurrentTabClosed\s*\(/.test(source);
const hasScopedRepositoryLocator = entry => entry.metadata?.repository_page_scope === 'popup' || /^(?:page\.)?frameLocator\s*\(/.test(entry.locator?.trim() || '');

function requiredRecordingCapabilities(envelopes) {
  const steps = envelopes.flatMap(envelopeSteps);
  const hasScopedRepository = envelopes.some(envelope => envelopeSteps(envelope).some(step => step.step_type === 'web' || !step.step_type)
    && envelope.object_repository?.some(hasScopedRepositoryLocator));
  return [
    ...(steps.some(step => usesRecordedWaits(step.automation_code)) ? ['recorded_waits_v1'] : []),
    ...(steps.some(step => usesRecordedLocators(step.automation_code)) ? ['recorded_locators_v1'] : []),
    ...(steps.some(step => usesRecordedPopupClose(step.automation_code)) || hasScopedRepository ? ['recorded_browser_contexts_v1'] : []),
    ...(steps.some(step => /\{@[tsr]\./i.test(step.api_request?.url || '') || step.api_request?.captures?.some(capture => /^header:/i.test(capture.path || ''))) ? ['api_response_bindings_v1'] : [])
  ];
}

module.exports = { envelopeSteps, requiredRecordingCapabilities };
