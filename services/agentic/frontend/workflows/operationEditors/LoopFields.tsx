import { limits } from "../../../shared/workflowNodeKinds.json";
import { workflowFieldInputs } from "./shared/fieldInputs";
import { FieldMappingFields } from "./shared/FieldMappingFields";
import type { WorkflowOperationEditorProps } from "./operationEditorTypes";

export function LoopFields({ data, onChange }: WorkflowOperationEditorProps) {
  const action = String(data.loopAction || "transform");
  const connected = action === "workflow";
  const stories = action === "storyPackets";
  const patch: WorkflowOperationEditorProps["onChange"] = change => {
    if (change.loopAction === "transform" && data.transformMapping == null) change.transformMapping = '{\n  "item": "$item"\n}';
    if (change.loopAction === "storyPackets") change.loopBatchSize = 1;
    if (change.loopAction && change.loopAction !== "workflow" && data.loopItemFailure !== undefined) change.loopItemFailure = undefined;
    onChange(change);
  };
  const { field, select, number } = workflowFieldInputs(data, patch);
  return <>
    {select("loopAction", "Action for each item", [
      ["workflow", "Connected workflow steps"],
      ["transform", "Map fields"],
      ["customAI", "AI review"],
      ["storyPackets", "Native Story pipeline"],
    ], "transform")}
    {field("loopSourceKey", "Items path", false, "input.items")}
    {number("loopMaxIterations", "Maximum items", 1, limits.max_loop_items, 10)}
    <p className="studio-caption">The items path must resolve to a list. Inputs above the configured limit fail before any item runs.</p>
    {!stories && number("loopBatchSize", connected ? "Batch size" : "Read-only batch size", 1, limits.max_loop_items, 1)}
    {connected ? <>
      {select("loopItemFailure", "When a batch fails", [["stop", "Stop workflow"], ["continue", "Record failure and continue"]], "stop")}
      {data.loopItemFailure === "continue" && <p className="studio-caption">Completed batches remain available in Output. Cancellation, deadline, access, provider and uncertain-operation failures still stop execution.</p>}
      <p className="studio-caption">Connect <strong>loop</strong> to the first body step and return the last body step to <strong>continue</strong>. Each batch must return before the next begins. <strong>Done</strong> receives the collected batch results.</p>
      <p className="studio-caption"><code>$input</code> contains the current batch array. With batch size 1, <code>$item</code> is the item. Iteration metadata includes index, number, total and batch size.</p>
    </> : <p className="studio-caption">{stories ? "Stories are loaded one at a time." : "With batch size 1, each item is passed directly. Larger batches are passed as arrays."} The next node receives the collected results.</p>}
    <p className="studio-caption">{stories ? "" : `Loops share a ${limits.max_loop_batches}-batch execution limit. `}This node’s timeout and the remaining workflow deadline apply across all items.</p>
    {action === "transform" && <FieldMappingFields data={data} onChange={onChange} itemScope />}
  </>;
}
