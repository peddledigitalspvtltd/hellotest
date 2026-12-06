import { WorkflowCodeView } from './WorkflowCodeView';
import { WorkflowDataView } from './WorkflowDataView';
import { automationArtifactSections, incompleteAutomation, type SprintAutomation } from './sprintDraftResults';
import type { StepApiRequest, StepApiValidation } from '@hellotest/platform/frontend/src/types';

const evidenceLabels = {
  blocked: 'Live grounding blocked',
  preview_only: 'Entry page inspected during generation',
  no_authored_expected_result: 'No expected result authored for this section',
  native_check_observed: 'Browser check observed during generation',
  source_assertions_pending_execution: 'Generated assertions await execution'
};

const comparisons = {eq:'equals', ne:'does not equal', contains:'contains', matches:'matches', exists:'exists', lt:'is under', lte:'is at most', gt:'is over', gte:'is at least'};

function ResponseCheck({check}: {check: StepApiValidation}) {
  const expected = check.expected === '' ? 'empty text' : check.expected;
  const compare = comparisons[check.operator || 'eq'];
  if (check.kind === 'json_schema') return <>Response matches the reviewed JSON schema</>;
  if (check.kind === 'header_present') return <>Header <code>{check.target}</code> is present</>;
  if (check.kind === 'body_contains' || check.kind === 'body_not_contains') return <>Response body {check.kind === 'body_contains' ? 'contains' : 'excludes'} <code>{expected}</code></>;
  if (check.kind === 'status') return <>Response status {compare} <code>{expected}</code></>;
  if (check.kind === 'response_time') return <>Response time {compare} <code>{expected} ms</code></>;
  return <>{check.kind === 'header' ? 'Header' : 'Response field'} <code>{check.target}</code> {compare}{check.operator !== 'exists' && <> <code>{expected}</code></>}</>;
}

function ApiAutomationSection({api}: {api: StepApiRequest}) {
  const checks = api.validations || [];
  const captures = api.captures?.filter(capture => capture.path && capture.parameter) || [];
  return <>
    <p><code>{api.method || 'GET'} {api.url}</code></p>
    {checks.length > 0 && <ul aria-label="Response checks">{checks.map((check, index) => <li key={index}><ResponseCheck check={check}/></li>)}</ul>}
    {captures.length > 0 && <ul aria-label="Response values used by later steps">{captures.map((capture, index) => <li key={index}>
      Save <code>{capture.path}</code> as <code>{capture.parameter?.startsWith('@') ? capture.parameter : `@${capture.parameter}`}</code>
    </li>)}</ul>}
    <details>
      <summary>Native API request</summary>
      <WorkflowDataView value={api} defaultMode="json" jsonLabel="Native API request and assertions" copyJsonLabel="Copy native API request" />
    </details>
  </>;
}

export function WorkflowAutomationSections({ draft, scriptOnly = false }: { draft: SprintAutomation; scriptOnly?: boolean }) {
  const sections = automationArtifactSections(draft);
  const apiOnly = sections.length > 0 && sections.every(step => (step.step_type || step.runtime) === 'api');
  const evidence = new Map(draft.browser_checks?.map(check => [check.step_id, evidenceLabels[check.expected_result_evidence]]));
  const completedSteps = new Set(draft.completed_step_ids || []);
  const blockedByStep = new Map(draft.blocked_steps?.map(blocker=>[blocker.step_id,blocker.reason]));
  if (scriptOnly && !incompleteAutomation(draft) && draft.executable?.code) {
    return <WorkflowCodeView code={draft.executable.code} filename={draft.executable.filename} />;
  }
  const isPending = (step: (typeof sections)[number]) => incompleteAutomation(draft) && !completedSteps.has(step.id || '');
  const pendingSections = sections.filter(isPending);
  // Sections that were never built only repeat the manual steps, so they are listed once, collapsed.
  const collapsePending = pendingSections.length > 1 && !scriptOnly;
  return <>
    {collapsePending && <details aria-label="Sections not built yet">
      <summary>{pendingSections.length} sections not built yet</summary>
      <ol>{pendingSections.map((step, index) => <li key={step.id ?? step.step_order ?? index}>
        {step.action}
        <small className="studio-caption"> · {blockedByStep.get(step.id || '') ? 'Blocked here · see what is needed above' : 'Waiting for the earlier section'}</small>
      </li>)}</ol>
    </details>}
    {sections.map((step, index) => {
      const pending = isPending(step);
      if (pending && collapsePending) return null;
      const api = !pending && (step.step_type || step.runtime) === 'api' ? step.api_request : undefined;
      const instructions = pending || scriptOnly ? undefined : step.automation_instructions?.instructions;
      const source = !pending && !api && !instructions?.length ? step.automation_code : null;
      const runtime = step.step_type || step.runtime;
      const check = step.id ? evidence.get(step.id) : undefined;
      if (!api && !instructions?.length && !source && !step.action && !step.expected_result && !check) return null;
      return <section key={step.id ?? step.step_order ?? index} aria-label={`Automation section ${step.step_order ?? index + 1}`}>
        {step.action && <h4>{step.action}</h4>}
        {step.expected_result && !pending && <p><strong>Expected result</strong> {step.expected_result}</p>}
        {pending && <p className="studio-caption">{blockedByStep.get(step.id || '') ? 'Blocked here · see what is needed above' : 'Waiting for the earlier section'}</p>}
        {check && <p className="studio-caption">{check}</p>}
        {api && <ApiAutomationSection api={api}/>}
        {source && (scriptOnly || !draft.executable?.code) && <WorkflowCodeView code={source} filename={`section-${step.step_order ?? index + 1}.js`} framework={runtime === 'android' || runtime === 'ios' ? 'Appium' : 'Playwright'} />}
        {Boolean(instructions?.length) && <ol aria-label="HelloTest instructions">
          {instructions?.map(instruction => <li key={instruction.operation_id}>
            <strong>{instruction.label}</strong>{instruction.args.length > 0 && <> <code>{instruction.args.join(' ')}</code></>}
            {instruction.detail && <p>{instruction.detail}</p>}
          </li>)}
        </ol>}
      </section>;
    })}
    {!scriptOnly && draft.synthetic_test_data?.length ? <ul aria-label="Synthetic test inputs">{draft.synthetic_test_data.map(({parameter}) => <li key={parameter}>
      <code>@{parameter}</code> · Synthetic test value{draft.parameter_values?.[parameter] && <> · <code>{draft.parameter_values[parameter]}</code></>}
    </li>)}</ul> : null}
    {!incompleteAutomation(draft) && draft.executable?.code && (!apiOnly || draft.executable.framework === 'playwright') &&
      <WorkflowCodeView code={draft.executable.code} filename={draft.executable.filename} />}
  </>;
}
