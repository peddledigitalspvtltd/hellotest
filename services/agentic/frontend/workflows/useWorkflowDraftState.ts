import { useEffect, useMemo, useRef, useState } from "react";
import { useEdgesState, useNodesState } from "@xyflow/react";
import type { AgenticWorkflowEdge, AgenticWorkflowNode } from "@hellotest/platform/frontend/src/types";
import { DEFAULT_RUN_INPUT, reviewDefinitionKey, type WorkflowDraft } from "./workflowGraph";

function draftKey(draft: WorkflowDraft, nodes: AgenticWorkflowNode[], edges: AgenticWorkflowEdge[], input: string) {
  return JSON.stringify([
    draft.id, draft.name, draft.description, reviewDefinitionKey(nodes, edges, draft.status, draft.trigger_kind, draft.settings),
    nodes.map(({ position }) => [position.x, position.y]), input
  ]);
}

export function useWorkflowDraftState() {
  const [draft, setDraft] = useState<WorkflowDraft | null>(null);
  const [runInput, setRunInput] = useState(DEFAULT_RUN_INPUT);
  const [nodes, setNodes, onNodesChange] = useNodesState<AgenticWorkflowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<AgenticWorkflowEdge>([]);
  const savedKey = useRef("");
  const currentKey = useMemo(() => draft ? draftKey(draft, nodes, edges, runInput) : "", [draft, nodes, edges, runInput]);
  const hasDraftChanges = currentKey !== "" && currentKey !== savedKey.current;

  useEffect(() => {
    if (!hasDraftChanges) return;
    const confirmUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", confirmUnload);
    return () => window.removeEventListener("beforeunload", confirmUnload);
  }, [hasDraftChanges]);

  const restoreDraft = (nextDraft: WorkflowDraft, nextNodes: AgenticWorkflowNode[], nextEdges: AgenticWorkflowEdge[], nextInput = runInput) => {
    savedKey.current = draftKey(nextDraft, nextNodes, nextEdges, nextInput);
    setDraft(nextDraft);
    setNodes(nextNodes);
    setEdges(nextEdges);
    setRunInput(nextInput);
  };

  return { draft, setDraft, nodes, setNodes, onNodesChange, edges, setEdges, onEdgesChange, runInput, setRunInput, hasDraftChanges, restoreDraft };
}
