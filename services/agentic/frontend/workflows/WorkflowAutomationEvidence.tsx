import { automationArtifactSections, automationBuildObserved, automationExecutionIssue, automationNeedsReconciliation, automationVerificationId, incompleteAutomation, type AutomationInputRequired, type AutomationIntentReviewItem, type AutomationRoute, type AutomationIntentQuestion, type SprintAutomation } from './sprintDraftResults';

const groundingLabels = {
  blocked: 'Application check blocked',
  observed: 'Authored browser actions observed',
  entry_inspected: 'Starting page inspected',
  not_established: 'Application evidence unavailable',
};


const gapLabels: Record<string, string> = {
  authored_action_not_performed: 'Authored action not performed', wrong_control: 'Different control used', extra_action: 'Extra action', outcome_not_checked: 'Outcome not checked'
};
function RouteList({routes, label}: {routes: AutomationRoute[]; label: string}) {
  return <ol aria-label={label}>{routes.map(route => <li key={`${route.rank}:${route.name}`}>
    {route.action === 'expand' ? 'Expand' : 'Open'} {route.role ? `${route.role} ` : ''}“{route.name}”{route.rationale ? <span className="studio-caption"> · {route.rationale}</span> : null}
  </li>)}</ol>;
}

function IntentQuestions({questions}: {questions: AutomationIntentQuestion[]}) {
  return <ul aria-label="Questions for the case owner">{questions.map(item => <li key={item.id}>
    {item.question}{item.options.length > 0 && <span className="studio-caption"> · {item.options.map(option => option.label).join(' / ')}</span>}
  </li>)}</ul>;
}

/** What the agent decided where the case wording and the live page differed: matched controls, likely steps, questions, review points. */
export function AutomationIntentReview({items = []}: {items?: AutomationIntentReviewItem[]}) {
  const shown = items.filter(item => item.resolution !== 'proceed' || item.substeps?.length);
  if (!shown.length) return null;
  return <details className="automation-intent-review" open={shown.some(item => item.resolution === 'ask_user')}>
    <summary>Agent decisions ({shown.length})</summary>
    <ul aria-label="Agent decisions">{shown.map((item, index) => <li key={`${item.step_id ?? item.step_order}:${item.mode}:${index}`}>
      <strong>{item.step_order != null ? `Section ${item.step_order}` : 'Case'}</strong>
      {item.resolution === 'use_equivalent' && item.equivalents?.map(match => <p key={`${match.authored_label}:${match.name}`}>
        “{match.authored_label}” matched to the {match.role || 'control'} “{match.name}” · {match.confidence} confidence{match.rationale ? ` · ${match.rationale}` : ''}
      </p>)}
      {item.resolution === 'decompose' && <><p>Performed as granular steps</p><ol aria-label="Likely steps">{item.substeps?.map(step => <li key={step}>{step}</li>)}</ol></>}
      {item.resolution === 'explore' && item.alternatives?.length ? <><p>Looked for the next control by trying the best-ranked routes</p><RouteList routes={item.alternatives} label="Ranked routes" /></> : null}
      {item.resolution === 'ask_user' && <><p>Needs your decision before this section can be verified</p>{item.questions?.length ? <IntentQuestions questions={item.questions} /> : null}</>}
      {item.resolution === 'fidelity' && <ul aria-label="Review points">{item.gaps?.map(gap => <li key={`${gap.kind}:${gap.detail}`}>{gapLabels[gap.kind] || gap.kind}: {gap.detail}</li>)}</ul>}
      {item.resolution === 'blocked' && <p>{item.summary || 'No observed control matched this wording.'}</p>}
    </li>)}</ul>
  </details>;
}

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
    {draft.live_validation?.status === 'blocked' && !draft.blocked_steps?.length && <div role="status" className="studio-notice">
      <p>{draft.live_validation.reason || 'Application validation stopped before completing the case.'}</p>
      {draft.live_validation.stopped_at_step_order != null && <p>Live validation stopped at section {draft.live_validation.stopped_at_step_order}.</p>}
      {liveEvidence > 0 && <p>{liveEvidence} browser {liveEvidence === 1 ? 'observation supports' : 'observations support'} this blocker.</p>}
      {draft.live_validation.explored_routes?.length ? <><p>Tried {draft.live_validation.explored_routes.length === 1 ? 'one alternative route' : `${draft.live_validation.explored_routes.length} alternative routes`} before stopping</p><RouteList routes={draft.live_validation.explored_routes} label="Routes tried" /></> : null}
      {draft.live_validation.completed_form_fields?.length ? <p>Filled the empty form fields {draft.live_validation.completed_form_fields.map(name => `“${name}”`).join(', ')} before stopping.</p> : null}
      {draft.live_validation.needs_decision && draft.live_validation.questions?.length ? <IntentQuestions questions={draft.live_validation.questions} /> : null}
      {draft.live_validation.model_asserted && <p>This difference was reported by the agent and could not be confirmed with a failing browser check.</p>}
      {!incomplete && <p>The generated code remains an unverified draft. A Test Engine run is required to establish its result.</p>}
    </div>}
    <AutomationIntentReview items={draft.intent_review} />
    {automationNeedsReconciliation(draft) && <AutomationReconciliationNotice />}
  </section>;
}
