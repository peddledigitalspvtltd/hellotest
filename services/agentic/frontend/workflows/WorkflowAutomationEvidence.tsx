import { automationArtifactSections, automationBuildObserved, automationExecutionIssue, automationNeedsReconciliation, automationVerificationId, incompleteAutomation, type AutomationInputRequired, type SprintAutomation } from './sprintDraftResults';

const groundingLabels = {
  blocked: 'Application check blocked',
  observed: 'Authored browser actions observed',
  entry_inspected: 'Starting page inspected',
  not_established: 'Application evidence unavailable',
};

export function AutomationReconciliationNotice() {
  return <p className="studio-notice" role="status">Check whether the last browser action changed the application. Reconcile the application state before rerunning the case.</p>;
}

export function AutomationRequiredInputs({input}: {input: AutomationInputRequired}) {
  const blocked = input.blocked_steps || [];
  const stepIssues = blocked.filter(step => step.step_order != null);
  const reasons = [...new Set(blocked.filter(step => step.step_order == null).map(step => step.reason))].filter(reason => reason && reason !== input.message);
  const context = [...new Set([...(input.required_context || []), ...blocked.flatMap(step => step.required_context || [])])];
  const parameters = [...new Set([...(input.required_parameters || []), ...blocked.flatMap(step => step.required_parameters || [])])];
  return <div role="status">
    {input.message && <p>{input.message}</p>}
    {reasons.map(reason => <p key={reason}>{reason}</p>)}
    {stepIssues.length > 0 && <ul aria-label="Sections that need input">{stepIssues.map((step, index) => <li key={`${step.step_id ?? step.step_order}:${index}`}>
      <strong>Section {step.step_order}</strong>{step.reason && <> · {step.reason}</>}
      {step.required_parameters?.length ? <span> · {step.required_parameters.join(', ')}</span> : null}
    </li>)}</ul>}
    {context.length > 0 && <><strong>Required context</strong><ul aria-label="Required context">{context.map(item => <li key={item}>{item}</li>)}</ul></>}
    {parameters.length > 0 && <><strong>Required parameters</strong><ul aria-label="Required parameters">{parameters.map(name => <li key={name}><code>{name}</code></li>)}</ul></>}
    {input.review_prior_actions && <AutomationReconciliationNotice />}
  </div>;
}

export function AutomationVerificationStatus({draft, showStatus = true}:{draft:SprintAutomation; showStatus?: boolean}) {
  const receipt = automationVerificationId(draft);
  const issue = showStatus ? automationExecutionIssue(draft) : undefined;
  const incomplete = incompleteAutomation(draft);
  const failure = receipt ? undefined : draft.verification?.failure;
  const sections = automationArtifactSections(draft);
  const failedSection = failure?.step_id ? sections.find(step => step.id === failure.step_id)?.step_order : undefined;
  const browserSections = sections.filter(step => (step.step_type || step.runtime) === 'web').length;
  const apiSections = sections.filter(step => (step.step_type || step.runtime) === 'api').length;
  const grounding = draft.execution_evidence?.grounding;
  const showObservedStatus = showStatus && !receipt && !issue && automationBuildObserved(draft);
  const liveEvidence = draft.live_validation?.evidence?.length || 0;
  const driver = draft.verification?.execution_driver === 'playwright_test_cli' ? 'Playwright Test CLI'
    : draft.verification?.execution_driver === 'native' ? 'HelloTest browser runner' : undefined;
  return <section aria-label="Automation execution evidence">
    {showStatus && <p role="status" title={receipt ? `Verification receipt ${receipt}` : undefined}>
      {receipt ? (draft.verification?.repair_count
        ? 'Verified after locator recovery'
        : 'Verified in an isolated browser check') : incomplete ? issue : showObservedStatus ? 'Browser actions observed · Replay pending'
          : `Generated, unverified${issue ? ` · ${issue}` : ''}`}
    </p>}
    {incomplete ? <p>{draft.completed_sections || 0} of {draft.total_sections ?? sections.length} sections generated and validated for review.</p> : sections.length > 0 && <p className="studio-caption">{sections.length} {sections.length === 1 ? 'section' : 'sections'}
      {browserSections > 0 && ` · ${browserSections} browser`}{apiSections > 0 && ` · ${apiSections} API`}
      {draft.validation?.status === 'passed' && ' · Source validation passed'}</p>}
    {grounding && !showObservedStatus && <p>{groundingLabels[grounding]}</p>}
    {draft.execution_evidence?.limitation && <p>{draft.execution_evidence.limitation}</p>}
    {receipt && <details><summary>Verification receipt</summary><dl>
      <div><dt>Run ID</dt><dd><code>{receipt}</code></dd></div>
      {driver && <div><dt>Runner</dt><dd>{driver}</dd></div>}
      <div><dt>Scope</dt><dd>One isolated browser replay with the resolved test data</dd></div>
      {draft.verification?.completed_operations != null && <div><dt>Completed operations</dt><dd>{draft.verification.completed_operations}</dd></div>}
      {draft.verification?.assertion_count != null && <div><dt>Assertions checked</dt><dd>{draft.verification.assertion_count}</dd></div>}
      {Boolean(draft.verification?.repair_count) && <div><dt>Locator corrections</dt><dd>{draft.verification?.repair_count}</dd></div>}
    </dl></details>}
    {failedSection != null && <p>Verification stopped in section {failedSection}{failure?.operation_index ? ` at operation ${failure.operation_index}` : ''}.</p>}
    {draft.verification?.message && <p>{draft.verification.message}</p>}
    {(draft.blocked_steps?.length || draft.required_inputs?.required_parameters?.length) ? <AutomationRequiredInputs input={{...draft.required_inputs,blocked_steps:draft.blocked_steps}} /> : null}
    {incomplete && draft.side_effects?.browser_effect_dispatched && <p>Some browser actions were sent before generation stopped. Review the application state before starting another run.</p>}
    {draft.live_validation?.status === 'blocked' && <div role="status" className="studio-notice">
      <p>{draft.live_validation.reason || 'Application validation stopped before completing the case.'}</p>
      {draft.live_validation.stopped_at_step_order != null && <p>Live validation stopped at section {draft.live_validation.stopped_at_step_order}.</p>}
      {liveEvidence > 0 && <p>{liveEvidence} browser {liveEvidence === 1 ? 'observation supports' : 'observations support'} this blocker.</p>}
      {!incomplete && <p>The generated code remains an unverified draft. A Test Engine run is required to establish its result.</p>}
    </div>}
    {automationNeedsReconciliation(draft) && <AutomationReconciliationNotice />}
  </section>;
}
