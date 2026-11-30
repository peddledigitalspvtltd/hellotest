import type { WorkflowOperationEditorProps } from "./operationEditorTypes";
import { workflowFieldInputs } from "./shared/fieldInputs";
export function TestOpsToolFields(props:WorkflowOperationEditorProps){
const {data,onChange}=props;
const {field}=workflowFieldInputs(data,onChange);

return (<>
          {field("knowledgeQuery", "Search question", true)}
          <p className="studio-caption">
            Searches indexed TestOps evidence in this project, with up to 10 matching snippets. Results include source IDs and retrieval limits.
          </p>
          {data.testOpsAction !== "read-runs" ? (
            <button
              type="button"
              onClick={() => onChange({ testOpsAction: "read-runs" })}
            >
              Use indexed TestOps search
            </button>
          ) : null}
        </>);
}
