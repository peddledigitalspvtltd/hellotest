import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { IconRefresh } from '@tabler/icons-react';
import { agenticApi } from '../../api.client';
import { automationAgentPresets } from '../nativeTaskProfiles';
import { useWorkflowSearch } from '../useWorkflowSearch';
import { workflowAutomationSettings } from '../workflowAutomationSettings';
import type { WorkflowOperationEditorProps } from './operationEditorTypes';
import { workflowFieldInputs } from './shared/fieldInputs';
import { useWorkflowTestEnvironments } from './shared/useWorkflowTestEnvironments';
import { WorkflowTestDataSetPicker } from './shared/WorkflowTestDataSetPicker';

function ManualCaseFields({ data, projectId, appTypeId, triggerInput, onChange }: WorkflowOperationEditorProps) {
  const [caseSearch, setCaseSearch] = useState('');
  const { query, searchPending } = useWorkflowSearch(caseSearch);
  const triggerHasCase = typeof triggerInput?.manual_test_case_id === 'string' && Boolean(triggerInput.manual_test_case_id.trim());
  const manualCases = useQuery({
    queryKey: ['workflow-manual-test-cases', projectId, appTypeId, query],
    queryFn: ({ signal }) => agenticApi.workflowManualCases.list({ project_id: projectId, app_type_id: appTypeId, search: query || undefined }, { signal }),
    enabled: Boolean(projectId && appTypeId) && !searchPending,
    retry: false,
    staleTime: 30_000,
  });
  const cases = searchPending ? [] : manualCases.data?.items || [];
  return <>
    <label><span>Find a manual Test Case</span><input type="search" aria-label="Find a manual Test Case" placeholder="Search by title or case ID"
      value={caseSearch} onChange={event => setCaseSearch(event.target.value)} /></label>
    <label><span>Manual Test Case</span><select aria-label="Manual Test Case" aria-busy={manualCases.isFetching || searchPending}
      value={String(data.automationManualCaseId || '')} onChange={event => onChange({ automationManualCaseId: event.target.value })}>
      <option value="">Use manual_test_case_id from the trigger</option>
      {Boolean(data.automationManualCaseId) && !cases.some(item => item.id === data.automationManualCaseId) && <option value={String(data.automationManualCaseId)}>Current saved selection</option>}
      {cases.map(item => <option key={item.id} value={item.id}>{item.display_id ? `${item.display_id} · ` : ''}{item.title}</option>)}
    </select></label>
    {manualCases.isFetching || searchPending ? <p role="status" className="studio-caption">Looking up manual Test Cases…</p>
      : manualCases.isError ? <div className="studio-parameter-actions"><p role="alert">Manual Test Cases could not be loaded.</p><button type="button" className="ghost-button compact" onClick={() => void manualCases.refetch()}><IconRefresh size={14} />Retry case search</button></div>
      : manualCases.data?.items.length === 0 && <p role="status" className="studio-caption">{query ? 'No manual Test Cases match the search in this application.' : 'No manual Test Cases are available in this application.'}</p>}
    {!data.automationManualCaseId && <p className="studio-caption">{triggerHasCase ? 'This run input specifies a manual Test Case.' : 'Select a case here or provide manual_test_case_id in the workflow input.'}</p>}
  </>;
}

export function AutomationBuildFields(props: WorkflowOperationEditorProps) {
  const { data, projectId, appTypeId, onChange } = props;
  const { field, select } = workflowFieldInputs(data, onChange);
  const { apiOnly: apiAutomation, browserMode, verificationMode, verificationRequested: verifiesAfterBuild, canVerifyWeb } = workflowAutomationSettings(data);
  const manualSource = data.automationSource === 'manual_case';
  const testEnvironments = useWorkflowTestEnvironments(projectId, appTypeId);
  const selectedEnvironment = testEnvironments.data?.find(item => item.id === data.testEnvironmentId);
  return <>
    <div className="studio-parameter-group">
      <h4>Test Case and runtime</h4>
      {select('automationRuntime', 'Automation Agent', [['auto', 'Automatic (Web, API or mixed)'], ...automationAgentPresets.map(preset => [preset.runtime, preset.label] as [string, string])], 'auto')}
      <p className="studio-caption">{apiAutomation
        ? "Builds HTTP requests, response assertions and captures from the API contract. Verify them in Test Runs."
        : data.automationRuntime === "web"
          ? "Builds Playwright source and mapped instructions from the case’s browser steps."
          : "Uses the case’s saved steps to build Playwright source, API requests, or both."}</p>
      {select('automationSource','Test Case source', [['manual_case','Saved manual Test Case'],['sprint','Upstream Sprint Test Case']], 'sprint')}
      {manualSource && <ManualCaseFields {...props} />}
      {manualSource && <WorkflowTestDataSetPicker projectId={projectId} appTypeId={appTypeId}
        value={data.testDataSource === 'dataset' ? String(data.testDataSetId || '') : ''} placeholder="Use the Test Case's linked data"
        onChange={testDataSetId => onChange({ testDataSource: testDataSetId ? 'dataset' : 'synthetic', testDataSetId })} />}
      <p className="studio-caption">{manualSource
        ? "Uses the saved actions, expected results, and authored values (including explicit blanks). Select a Test Data Set to supply missing inputs. If the case already links a set, choose the same one."
        : "Uses the upstream Test Case’s actions, expected results, and prepared data. Output identifies missing required inputs by case section."}</p>
    </div>
    <div className="studio-parameter-group">
      <h4>Test environment</h4>
      <label><span>Test Environment</span><select aria-label="Test Environment" value={String(data.testEnvironmentId || "")} onChange={event => {
        const testEnvironmentId = event.target.value;
        onChange({ testEnvironmentId, ...(!testEnvironmentId && !apiAutomation && verifiesAfterBuild ? { automationVerificationMode: "generate_only" } : {}) });
      }}>
        <option value="">No Test Environment selected</option>
        {data.testEnvironmentId && !selectedEnvironment ? <option value={String(data.testEnvironmentId)}>Unavailable environment · choose another</option> : null}
        {(testEnvironments.data || []).map(item => <option key={item.id} value={item.id}>{item.name}{item.base_url ? ` · ${item.base_url}` : item.app_type_id ? " · application" : " · shared"}</option>)}
      </select></label>
      <div className="studio-parameter-actions"><button type="button" className="ghost-button compact" disabled={testEnvironments.isFetching} onClick={() => void testEnvironments.refetch()}><IconRefresh size={14} />Refresh</button></div>
      {testEnvironments.isError ? <p role="alert">Test Environments could not be loaded. Refresh to retry.</p> : !testEnvironments.isFetching && !testEnvironments.data?.length ? <p role="status">No Test Environments are available for this project and application.</p> : null}
      {selectedEnvironment ? <p className="studio-caption">{selectedEnvironment.base_url || "No base URL configured"}{selectedEnvironment.variables?.length ? ` · ${selectedEnvironment.variables.length} variables, including protected values` : " · no environment variables"}</p> : null}
      {field('automationStartUrl',apiAutomation ? 'Base URL for relative API requests' : 'Start URL (optional fallback)',false,'https://test.example.com/')}
      <p className="studio-caption">The environment provides the primary URL and protected values through references such as @r.username.</p>
    </div>
    {!apiAutomation && <div className="studio-parameter-group">
      <h4>Browser and verification</h4>
      <label><span>Browser generation</span><select aria-label="Browser generation" value={browserMode} onChange={event => {
        const mode = event.target.value;
        onChange({ automationBrowserMode: mode, ...(mode !== "perform_steps" && verifiesAfterBuild ? { automationVerificationMode: "generate_only" } : {}) });
      }}>
        <option value="read_only">Inspect the starting page only</option>
        <option value="perform_steps">Perform the test steps</option>
        <option value="offline">Generate without a browser</option>
      </select></label>
      <p className="studio-caption">{browserMode === "perform_steps"
        ? "Playwright MCP checks locators and performs the authored browser actions, including submissions. An uncertain action stops the build for review."
        : browserMode === "offline"
          ? "Build a draft from the case and supplied evidence. Application execution remains pending."
          : "Playwright MCP observes the rendered starting page. The authored test steps await execution after generation."}</p>
      <label><span>After generating</span><select aria-label="After generating" value={verificationMode}
        onChange={event => onChange({ automationVerificationMode: event.target.value })}>
        <option value="generate_only">Generate source</option>
        <option value="verify" disabled={!canVerifyWeb}>Run generated web test</option>
        <option value="verify_repair" disabled={!canVerifyWeb}>Run with locator recovery</option>
        <option value="verify_cli" disabled={!canVerifyWeb}>Run with Playwright Test CLI</option>
      </select></label>
      {canVerifyWeb && verifiesAfterBuild && <p className="studio-caption">{verificationMode === "verify_cli"
        ? "Playwright Test CLI runs the generated browser test in fresh Chromium."
        : "HelloTest runs the generated browser test in fresh Chromium."} The test uses the case’s data sources and repeats its actions. API and mixed cases need a Test Run.</p>}
      {canVerifyWeb && verificationMode === "verify_repair" && <p className="studio-caption">If a locator fails before any interaction, the agent can propose one correction from the failure snapshot and keep it only after a passing replay.</p>}
      {!canVerifyWeb && <p className={verifiesAfterBuild ? "studio-notice" : "studio-caption"} role={verifiesAfterBuild ? "alert" : undefined}>Web verification requires Perform the test steps and a Test Environment.{verifiesAfterBuild && " Update the saved settings before running this node."}</p>}
    </div>}
    {!manualSource && select("readinessPolicy", "Readiness handling", [["verify-inputs", "Build Agent verifies inputs"], ["require-ready", "Require a ready assurance assessment"]], "verify-inputs")}
  </>;
}
