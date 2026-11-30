import type { WorkflowOperationEditorProps } from "./operationEditorTypes";
import { workflowFieldInputs } from "./shared/fieldInputs";
export function RepositoryToolFields(props:WorkflowOperationEditorProps){
const {data,onChange}=props;
const {field}=workflowFieldInputs(data,onChange);

return (<>
          {field("knowledgeQuery", "Search question", true)}
          <p className="studio-caption">
            Searches indexed repository evidence in this project. Results include source IDs and retrieval limits.
          </p>
          
        </>);
}
