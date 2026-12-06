import {nativeTaskDefaults,nativeTaskProfiles,nativeTaskResetPatch} from "../nativeTaskProfiles";
import type { WorkflowOperationEditorProps } from "./operationEditorTypes";
import { AutomationBuildFields } from "./AutomationBuildFields";
import { workflowFieldInputs } from "./shared/fieldInputs";
import { WorkflowTestDataSetPicker } from './shared/WorkflowTestDataSetPicker';
export function ArtifactTaskFields(props:WorkflowOperationEditorProps){
const {data,projectId,appTypeId,triggerInput,onChange}=props;
const {field, select}=workflowFieldInputs(data,onChange);
const automation=data.artifactTask==='automation-engineer';
const testDataGenerator=data.artifactTask==='test-data-generator';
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
        {!automation && <div className="studio-parameter-group">{guidance}
          {(data.artifactTask === "contract-comprehension" || data.artifactTask === "security-governance") && <p className="studio-caption">This agent runs without a model: its result is computed from the evidence and can be reproduced. The guidance above documents its policy.</p>}
          {data.artifactTask === "security-governance" && <p className="studio-caption">Place it after the Automation Build Agent inside For each Test Case. A failed gate withholds the case from the Library whatever its position.</p>}
        </div>}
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
          {data.testDataSource === "dataset" && <WorkflowTestDataSetPicker projectId={projectId} appTypeId={appTypeId}
            value={String(data.testDataSetId || '')} placeholder="Choose a Test Data Set" onChange={testDataSetId => onChange({ testDataSetId })} />}
          <p className="studio-caption">Reads the parameters used by each case. Saved case values and linked Test Data Sets take precedence. Synthetic mode generates sample values for eligible missing parameters. Output lists missing values and their affected steps.</p>
        </div>}
        {automation && <details className="studio-parameter-group">
          <summary>Build instructions and guardrails</summary>
          <div className="studio-build-guidance">{guidance}</div>
        </details>}
      </>);
}
