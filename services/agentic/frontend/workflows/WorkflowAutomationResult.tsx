import { useState } from 'react';
import type { AgenticWorkflowFailureDetails } from '@hellotest/platform/frontend/src/types';
import { useCapabilityAccess } from '@hellotest/platform/frontend/src/platform/hooks/useCapabilityAccess';
import { agenticApi } from '../api.client';
import { WorkflowAutomationSections } from './WorkflowAutomationSections';
import { WorkflowFailureDetails } from './WorkflowFailureDetails';
import { automationBuildObserved, automationExecutionIssue, automationVerificationId, isPreparedCaseData, workflowPublicationReceipts, type AutomationInputRequired, type SprintAutomation, type SprintAutomationRow, type SprintTestData } from './sprintDraftResults';
import { AutomationReconciliationNotice, AutomationRequiredInputs, AutomationVerificationStatus } from './WorkflowAutomationEvidence';
import { WorkflowTestDataDetails } from './WorkflowTestDataResult';

type CaseResult = {
  manual_case?: {id?: string; display_id?: string; title?: string; revision?: number};
  automation?: SprintAutomation;
  test_data?: SprintTestData;
  saved_automation_case_id?: string;
  automation_input_required?: AutomationInputRequired;
  automation_failure?: AgenticWorkflowFailureDetails;
};

function AutomationCaseData({data}: {data: SprintTestData}) {
  return <details>
    <summary>Test data · {data.status === 'ready' ? 'Ready' : 'Needs input'}</summary>
    <WorkflowTestDataDetails data={data} />
  </details>;
}

function SprintAutomationCaseData({row, index, clientId}: {row: SprintAutomationRow; index: number; clientId?: string}) {
  const prepared = row.test_data;
  if (!prepared || isPreparedCaseData(prepared)) return null;
  const data = Array.isArray(prepared) ? prepared[index] : clientId ? prepared[clientId] : undefined;
  return isPreparedCaseData(data) ? <AutomationCaseData data={data} /> : null;
}

function ScriptOutcome({draft}: {draft:SprintAutomation}) {
  const issue = automationExecutionIssue(draft);
  return <>
    <p role="status">{issue || (automationVerificationId(draft) ? 'Verified in an isolated browser check'
      : automationBuildObserved(draft) ? 'Browser actions observed · Replay pending' : 'Generated, unverified')}</p>
    {(draft.blocked_steps?.length || draft.required_inputs?.required_parameters?.length)
      ? <AutomationRequiredInputs input={{...draft.required_inputs,blocked_steps:draft.blocked_steps}} /> : null}
    {draft.live_validation?.status === 'blocked' && draft.live_validation.reason ? <p>
      {draft.live_validation.stopped_at_step_order != null ? `Section ${draft.live_validation.stopped_at_step_order} · ` : ''}{draft.live_validation.reason}
    </p> : null}
    {draft.side_effects?.browser_effect_dispatched && draft.completion_status === 'partial' ? <AutomationReconciliationNotice /> : null}
  </>;
}

export function WorkflowAutomationResult({value,runId,nodeId,projectId,iterationPath,canAccept,scriptOnly=false}:{
  value:unknown;runId:string;nodeId:string;projectId:string;iterationPath?:Array<string|number>;canAccept:boolean;scriptOnly?:boolean;
}) {
  const {can}=useCapabilityAccess(projectId);
  const [saved,setSaved]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = value as CaseResult;
  if (!result.manual_case) return null;
  const draft = result.automation, input = result.automation_input_required;
  const savedCaseId = can('testcase.view') && can('automation.view') ? result.saved_automation_case_id || saved : '';
  const save = async () => {
    setBusy(true);setError('');
    try {
      const result=await agenticApi.agenticWorkflows.acceptWorkflowDraft(runId,{node_id:nodeId,story_index:0,case_index:0,kind:'automation',
        ...(iterationPath?.length ? {iteration_path:iterationPath} : {})});
      setSaved(result.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The automation draft could not be saved.');
    } finally { setBusy(false); }
  };
  return <section aria-label="Manual Test Case automation">
    <h4>{result.manual_case.title || result.manual_case.display_id || 'Manual Test Case'}</h4>
    {result.manual_case.id && can('testcase.view') && <a href={`/test-cases?case=${encodeURIComponent(result.manual_case.id)}`}>Open manual Test Case</a>}
    {!scriptOnly && result.test_data && <AutomationCaseData data={result.test_data} />}
    {input && <AutomationRequiredInputs input={input} />}
    {result.automation_failure && <div role="status"><p>{result.automation_failure.message}</p><WorkflowFailureDetails value={result.automation_failure}/>
      {(result.automation_failure.reconciliation_required || result.automation_failure.outcome_unknown) && <AutomationReconciliationNotice />}
    </div>}
    {draft && <>
      {scriptOnly ? <ScriptOutcome draft={draft}/> : <AutomationVerificationStatus draft={draft}/>}
      {can('automation.code.view') && <WorkflowAutomationSections draft={draft} scriptOnly={scriptOnly}/>}
      {savedCaseId ? <p role="status">Saved for review · Verify the Library case in a Test Run · <a href={`/automation?case=${encodeURIComponent(savedCaseId)}`}>Open in Test Automation</a></p>
        : canAccept && draft.validation?.status === 'passed' && can('testcase.view') && can('testcase.create') && can('automation.view') && can('automation.build') && can('automation.code.view') &&
          <button type="button" className="primary-button" disabled={busy} onClick={()=>void save()}>{busy ? 'Saving…' : 'Save automation draft'}</button>}
      {error && <p role="alert">{error}</p>}
    </>}
  </section>;
}

export function WorkflowSprintAutomationResult({ value, publication, projectId, scriptOnly = false }: { value: unknown; publication?: unknown; projectId: string; scriptOnly?:boolean }) {
  const { can } = useCapabilityAccess(projectId);
  if (!Array.isArray(value)) return null;
  const savedCases = can('testcase.view') && can('automation.view')
    ? [...new Map(workflowPublicationReceipts(publication).filter(receipt => receipt.kind === 'automation').map(receipt => [receipt.id, receipt])).values()]
    : [];
  return <>{savedCases.length > 0 && <details>
    <summary>{savedCases.length} automation {savedCases.length === 1 ? 'draft saved' : 'drafts saved'} for review</summary>
    <p>Verify the Library cases in a Test Run.</p>
    <ul>{savedCases.map(receipt => <li key={receipt.id}><a href={`/automation?case=${encodeURIComponent(receipt.id)}`}>{receipt.title || 'Open in Test Automation'}</a></li>)}</ul>
  </details>}
  {(value as SprintAutomationRow[]).map((row, index) => <section key={index}>
    {(row.title || row.story?.title) && <h4>{row.title || row.story?.title}</h4>}
    {!scriptOnly && isPreparedCaseData(row.test_data) && <AutomationCaseData data={row.test_data} />}
    {row.automation?.map((draft, draftIndex) => draft && <section key={draftIndex}>
      {draft.title && draft.title !== row.title && <h5>{draft.title}</h5>}
      {scriptOnly ? <ScriptOutcome draft={draft}/> : <AutomationVerificationStatus draft={draft}/>}
      {!scriptOnly && <SprintAutomationCaseData row={row} index={draft.case_index ?? draftIndex} clientId={draft.client_id} />}
      {can('automation.code.view') && <WorkflowAutomationSections draft={draft} scriptOnly={scriptOnly}/>}
    </section>)}
    {row.automation_input_required?.map((item, itemIndex) => item && <div key={itemIndex}>
      <AutomationRequiredInputs input={item} />
      {!scriptOnly && <SprintAutomationCaseData row={row} index={item.case_index} clientId={item.client_id} />}
    </div>)}
    {row.automation_failures?.map((item, itemIndex) => item && <div role="status" key={itemIndex}>
      <p>{item.message}</p>
      {!scriptOnly && <SprintAutomationCaseData row={row} index={item.case_index} clientId={item.client_id} />}
      <WorkflowFailureDetails value={item}/>
      {(item.reconciliation_required || item.outcome_unknown) && <AutomationReconciliationNotice />}
    </div>)}
  </section>)}</>;
}
