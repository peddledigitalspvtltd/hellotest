import type { WorkflowOperationEditorProps } from "./operationEditorTypes";
import { workflowFieldInputs } from "./shared/fieldInputs";

export function ResultFields({ data, onChange }: WorkflowOperationEditorProps) {
  const { field } = workflowFieldInputs(data, onChange);
  return <>
    <label>
      <span>Result title</span>
      <input maxLength={120} value={String(data.resultTitle ?? "")} onChange={event => onChange({ resultTitle: event.target.value })} />
    </label>
    {field("resultFields", "Fields to show", true, "customer.email, status")}
    <p className="studio-caption">Enter up to 20 paths relative to the connected input, separated by commas or line breaks. Lists use the same paths for each row. Leave blank to show the full input.</p>
  </>;
}
