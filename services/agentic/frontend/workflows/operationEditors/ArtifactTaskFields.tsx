import {useQuery} from "@tanstack/react-query";
import {IconRefresh} from "@tabler/icons-react";
import {agenticApi} from "../../api.client";
import {nativeTaskDefaults,nativeTaskProfiles,nativeTaskResetPatch} from "../nativeTaskProfiles";
import type { WorkflowOperationEditorProps } from "./operationEditorTypes";
import { AutomationBuildFields } from "./AutomationBuildFields";
import { workflowFieldInputs } from "./shared/fieldInputs";
export function ArtifactTaskFields(props:WorkflowOperationEditorProps){
const {data,projectId,appTypeId,triggerInput,onChange}=props;
const {field, select}=workflowFieldInputs(data,onChange);
const automation=data.artifactTask==='automation-engineer';
const testDataGenerator=data.artifactTask==='test-data-generator';
const testDataSets = useQuery({
    queryKey: ["workflow-test-data-sets", projectId, appTypeId],
    queryFn: ({ signal }) => agenticApi.workflowTestDataSets.list({ project_id: projectId, ...(appTypeId ? { app_type_id: appTypeId } : {}) }, { signal }),
    enabled: Boolean(projectId && appTypeId && testDataGenerator && data.testDataSource === "dataset"),
    retry: false,
    staleTime: 30000,
  });
const guidance = <>
  {field("task", "Task", true)}
  {field("instructions", "Instructions", true)}
  {field("guardrails", "Guardrails", true)}
  <button type="button" className="ghost-button" onClick={() => onChange(nativeTaskResetPatch(String(data.artifactTask || "story-assurance")))}>Restore task defaults</button>
</>;
return (<>
        <label><span>Native task</span><select aria-label="Native task" value={String(data.artifactTask || "story-assurance")} onChange={event => onChange({ ...nativeTaskDefaults(event.target.value), prompt: "" })}>
          {Object.entries(nativeTaskProfiles).map(([value, profile]) => <option key={value} value={value}>{profile.label}</option>)}
        </select></label>
        {!automation && <div className="studio-parameter-group">{guidance}</div>}
        {automation && <AutomationBuildFields {...props} />}
        {data.artifactTask === "test-case-generation" && <div className="studio-parameter-group">
          <h4>Case generation</h4>
          <label><span>Test Cases per Story</span><input type="number" aria-label="Test Cases per Story" min={1} max={10} step={1}
            value={String(data.maxCasesPerStory ?? triggerInput?.max_cases_per_story ?? 5)}
            onChange={event => onChange({ maxCasesPerStory: event.target.value === "" ? "" : Number(event.target.value) })} /></label>
          {select("authoringMode", "Test Case format", [["structured", "Structured steps"], ["gherkin", "Gherkin scenarios"]], String(triggerInput?.authoring_mode || "structured"))}
          {field("generationInstructions", "Generation guidance (optional)", true, "Additional coverage or test data requirements")}
          <p className="studio-caption">Uses the current Story title, description and acceptance criteria. Saved cases are AI generated and pending review.</p>
        </div>}
        {testDataGenerator && <div className="studio-parameter-group">
          <h4>Case test data</h4>
          {select("testDataSource", "Data source", [["synthetic", "Generate synthetic data"], ["dataset", "Use a Test Data Set"]], "synthetic")}
          {data.testDataSource === "dataset" && <>
            <label><span>Test Data Set</span><select aria-label="Test Data Set" value={String(data.testDataSetId || "")} onChange={event => onChange({ testDataSetId: event.target.value })}>
              <option value="">Choose a Test Data Set</option>
              {data.testDataSetId && !testDataSets.data?.some(item => item.id === data.testDataSetId) ? <option value={String(data.testDataSetId)}>Unavailable Test Data Set · choose another</option> : null}
              {(testDataSets.data || []).map(item => <option key={item.id} value={item.id}>{item.name}{item.app_type_id ? " · application" : " · shared"}</option>)}
            </select></label>
            <div className="studio-parameter-actions"><button type="button" className="ghost-button compact" disabled={testDataSets.isFetching} onClick={() => void testDataSets.refetch()}><IconRefresh size={14} />Refresh</button></div>
            {testDataSets.isError ? <p role="alert">Test Data Sets could not be loaded. Refresh to retry.</p> : !testDataSets.isFetching && !testDataSets.data?.length ? <p role="status">No Test Data Sets are available for this project and application.</p> : null}
          </>}
          <p className="studio-caption">Reads the parameters used by each case. Saved case values and linked Test Data Sets take precedence. Synthetic mode generates sample values for eligible missing parameters. Output lists missing values and their affected steps.</p>
        </div>}
        {automation && <details className="studio-parameter-group">
          <summary>Build instructions and guardrails</summary>
          <div className="studio-build-guidance">{guidance}</div>
        </details>}
      </>);
}
