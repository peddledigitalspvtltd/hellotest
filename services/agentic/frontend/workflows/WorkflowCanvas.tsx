import {
  Background,
  Controls,
  ControlButton,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  type EdgeProps,
  useNodesInitialized,
  useReactFlow,
  useUpdateNodeInternals,
  type ReactFlowProps,
} from "@xyflow/react";
import { createContext, useContext, useEffect, useRef, useState, useMemo, type RefObject } from "react";
import { IconCheck, IconPlus, IconFocusCentered, IconZoomIn } from "@tabler/icons-react";
import { loopPresentationBodies } from "./workflowPresentation";
import { WorkflowNodeIcon } from "./WorkflowNodeIcon";
import type {
  AgenticWorkflowNode,
  AgenticWorkflowEdge,
  AgenticWorkflowNodeData,
} from "@hellotest/platform/frontend/src/types";
import { isLoopReturnEdge, isWorkflowLoop, nodeKindLabels, executableNodeKinds, workflowSourceHandles, type WorkflowNodeKind, type NodeInsertion } from "./workflowGraph";

const InsertionContext = createContext<((insertion: NodeInsertion) => void) | undefined>(undefined);
const ConnectedPortsContext = createContext(new Set<string>());
const portHints: Partial<Record<string, Record<string, string>>> = {
  condition: { true: "Passes input when the condition matches", false: "Passes input when the condition does not match" },
  loop: { loop: "Passes the current batch to the loop body", done: "Passes collected batch results after the loop ends" },
};

export const EXECUTABLE_NODE_KINDS = executableNodeKinds;
const LoopPresentation = createContext<{ collapsed: Set<string>; bodies: Record<string,Set<string>>; toggle: (id:string)=>void }>({collapsed:new Set(),bodies:{},toggle:()=>{}});
function WorkflowNode({
  id,
  data,
  selected,
}: {
  id: string;
  data: AgenticWorkflowNodeData;
  selected?: boolean;
}) {
  const kind = String(data.kind || "agent") as WorkflowNodeKind;
  const status = String(data.runStatus || "");
  const disabled = data.disabled === true;
  const onInsert = useContext(InsertionContext);
  const loops = useContext(LoopPresentation);
  const connectedPorts = useContext(ConnectedPortsContext);
  const ports = workflowSourceHandles({ id, data } as AgenticWorkflowNode);
  const connectedLoop = isWorkflowLoop({ id, data } as AgenticWorkflowNode);
  const mergeInputs = kind === "aggregator" && !["waitAllAppend", "waitAllMerge"].includes(String(data.mergeMode || "waitAllAppend"));
  const updateNodeInternals = useUpdateNodeInternals();
  const portSignature = JSON.stringify([ports, connectedLoop, mergeInputs]);
  useEffect(() => { updateNodeInternals(id); }, [id, portSignature, updateNodeInternals]);
  const addButton = (handle?: string, top?: string) => onInsert && !connectedPorts.has(`${id}:${handle || ""}`) && (
    <button type="button" className="studio-node-add nodrag nopan" style={top ? { top: `calc(${top} - 12px)` } : undefined}
      aria-label={`Add node after ${String(data.label || id)}${handle ? ` (${handle})` : ""}`}
      onClick={event => { event.stopPropagation(); onInsert({ sourceId: id, sourceHandle: handle }); }}>
      <IconPlus size={15} />
    </button>
  );
  return (
    <div
      className={`studio-node ${selected ? "is-selected" : ""}`}
      data-kind={kind}
      data-status={status}
      data-disabled={disabled || undefined}
      data-multi-output={ports.length > 0 || undefined}
      style={ports.length > 2 ? { minHeight: `${56 + ports.length * 34}px` } : undefined}
    >
      {kind !== "trigger" && (mergeInputs ? <>{[1, 2].map((number, index) => <span key={number}><Handle type="target" id={`input-${number}`} position={Position.Left} style={{ top: `${32 + index * 44}%` }} aria-label={`Merge input ${number}`} title={`Receives the ${index === 0 ? "first" : "second"} branch for this merge`} /><span className="studio-input-port-label" style={{ top: `${25 + index * 44}%` }}>{number}</span></span>)}</> : <Handle type="target" position={Position.Left} aria-label="Input" title={connectedLoop ? "Receives the list to process" : undefined} style={connectedLoop ? { top: "32%" } : undefined} />)}
      {connectedLoop && <><Handle type="target" id="continue" position={Position.Left} style={{ top: "76%" }} aria-label="Continue loop with batch result" title="Collects one batch result before starting the next batch" /><span className="studio-input-port-label" style={{ top: "69%" }}>continue</span></>}
      {status === "running" && <svg className="studio-node-progress" aria-hidden="true"><rect x="1.5" y="1.5" width="calc(100% - 3px)" height="calc(100% - 3px)" rx="12" /></svg>}
      <span className="studio-node-icon">
        <WorkflowNodeIcon kind={kind} size={23} />
      </span>
      <div>
        <small>{nodeKindLabels[kind] || kind}</small>
        <strong>{String(data.label || "Untitled step")}</strong>
        <span>
          {disabled ? "Disabled" : status
            ? status.replace(/_/g, " ")
            : EXECUTABLE_NODE_KINDS.has(kind)
              ? kind === "trigger"
                ? "On configured trigger"
                : kind === "output"
                  ? "Review the results"
                  : onInsert ? "Open to configure" : "View step"
              : "Unsupported node"}
        </span>
      </div>
      {connectedLoop && loops.bodies[id]?.size > 0 && <button type="button" className="studio-loop-collapse nodrag nopan" aria-expanded={!loops.collapsed.has(id)} aria-label={`${loops.collapsed.has(id) ? "Expand" : "Collapse"} loop body for ${data.label || id}`} onClick={event=>{event.stopPropagation();loops.toggle(id);}}>{loops.collapsed.has(id) ? "Expand" : "Collapse"} {loops.bodies[id].size} steps</button>}
      {status === "completed" && (
        <IconCheck className="studio-node-check" size={15} />
      )}
      {ports.length ? (
        ports.map((port, index) => {
          const top = `${ports.length === 2 ? 32 + index * 44 : ((index + 1) / (ports.length + 1)) * 100}%`;
          const hint = portHints[kind]?.[port.id] || port.label;
          return <span key={port.id}><Handle type="source" id={port.id} position={Position.Right} style={{ top }} aria-label={`Output ${port.label}`} title={hint} /><span className="studio-port-label" style={{ top: `calc(${top} - 9px)` }} title={hint}>{port.label}</span>{addButton(port.id, top)}</span>;
        })
      ) : (
        !["output", "stop"].includes(kind) && !(kind === "dataOperation" && data.dataOperation === "switch") && <><Handle type="source" position={Position.Right} />{addButton()}</>
      )}
    </div>
  );
}
const nodeTypes = { agenticStep: WorkflowNode };
function WorkflowEdge(props: EdgeProps) {
  const onInsert = useContext(InsertionContext);
  const [defaultPath, defaultX, defaultY] = getBezierPath(props);
  const returning = props.data?.loopReturn === true;
  const laneY = Math.max(props.sourceY, props.targetY) + 90;
  const path = returning ? `M ${props.sourceX},${props.sourceY} C ${props.sourceX + 80},${props.sourceY} ${props.sourceX + 80},${laneY} ${props.sourceX},${laneY} L ${props.targetX},${laneY} C ${props.targetX - 80},${laneY} ${props.targetX - 80},${props.targetY} ${props.targetX},${props.targetY}` : defaultPath;
  const x = returning ? (props.sourceX + props.targetX) / 2 : defaultX;
  const y = returning ? laneY : defaultY;
  return <>
    <BaseEdge id={props.id} path={path} markerStart={props.markerStart} markerEnd={props.markerEnd} style={props.style}
      label={props.label} labelX={x} labelY={onInsert ? y - 22 : y} labelStyle={props.labelStyle}
      labelShowBg={props.labelShowBg} labelBgStyle={props.labelBgStyle} labelBgPadding={props.labelBgPadding} labelBgBorderRadius={props.labelBgBorderRadius} />
    {onInsert && <EdgeLabelRenderer>
      <button type="button" className="studio-edge-add nodrag nopan" aria-label="Insert node on connection"
        style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
        onClick={event => { event.stopPropagation(); onInsert({ edgeId: props.id }); }}><IconPlus size={14} /></button>
    </EdgeLabelRenderer>}
  </>;
}
const edgeTypes = { workflow: WorkflowEdge };
const initialFit = { padding:0.2, maxZoom:1 };
function FitCanvas({ container, enabled = true }: { container: RefObject<HTMLDivElement>; enabled?: boolean }) {
  const initialized = useNodesInitialized();
  const { fitView } = useReactFlow();
  useEffect(() => {
    if (!enabled || !initialized || !container.current) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(
        () => void fitView(initialFit),
      );
    });
    observer.observe(container.current);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [initialized, fitView, container, enabled]);
  return null;
}
function FocusSelectedStep({ id }: { id: string }) {
  const { fitView } = useReactFlow();
  return <ControlButton title="Focus selected step" aria-label="Focus selected step" onClick={() => void fitView({ nodes: [{ id }], padding: 0.35, minZoom: 0.6, maxZoom: 1, duration: 200 })}><IconFocusCentered size={16} /></ControlButton>;
}
function FitReadableView() {
  const {fitView}=useReactFlow();
  return <ControlButton title="Fit at readable zoom" aria-label="Fit at readable zoom" onClick={()=>void fitView({...initialFit,minZoom:0.42,duration:200})}>
    <IconZoomIn size={16}/>
  </ControlButton>;
}
function FollowExecution({ id, request }: { id?: string; request?: number }) {
  const initialized = useNodesInitialized();
  const { fitView, getNode } = useReactFlow();
  useEffect(() => {
    if (!initialized || !id || !getNode(id)) return;
    // The camera follows a new running step, never every polling update. Users
    // can still pan/zoom while the same step runs or disable following entirely.
    void fitView({ nodes: [{ id }], padding: 0.45, minZoom: 0.8, maxZoom: 1.05, duration: 350 });
  }, [id, request, initialized, fitView, getNode]);
  return null;
}
export function WorkflowCanvas(
  { onInsert, focusNodeId, followNodeId, focusRequest, autoFitOnResize = true, ...props }: ReactFlowProps<AgenticWorkflowNode, AgenticWorkflowEdge> & { onInsert?: (insertion: NodeInsertion) => void; focusNodeId?: string; followNodeId?: string; focusRequest?: number; autoFitOnResize?: boolean },
) {
  const container = useRef<HTMLDivElement>(null);
  const [collapsed,setCollapsed] = useState(new Set<string>());
  const bodies = useMemo(()=>loopPresentationBodies(props.nodes || [],props.edges || []),[props.nodes,props.edges]);
  useEffect(()=>{ if (focusNodeId) setCollapsed(current=>new Set([...current].filter(owner=>!bodies[owner]?.has(focusNodeId)))); },[focusNodeId,focusRequest,bodies]);
  const hidden = new Set([...collapsed].flatMap(owner=>[...(bodies[owner] || [])]));
  return (
    <LoopPresentation.Provider value={{collapsed,bodies,toggle:id=>setCollapsed(current=>{const next=new Set(current); if(next.has(id))next.delete(id);else next.add(id);return next;})}}><InsertionContext.Provider value={onInsert}><ConnectedPortsContext.Provider value={new Set(props.edges?.filter(edge => props.nodes?.find(node => node.id === edge.target)?.data.kind !== "errorHandler").map(edge => `${edge.source}:${edge.sourceHandle || ""}`))}><div ref={container} className="studio-canvas">
      <ReactFlow<AgenticWorkflowNode, AgenticWorkflowEdge>
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={initialFit}
        minZoom={0.15}
        maxZoom={1.8}
        deleteKeyCode={null}
        {...props}
        nodes={props.nodes?.map(node=>({...node,hidden:hidden.has(node.id)}))}
        edgeTypes={edgeTypes}
        edges={props.edges?.map(edge => {
          const returning = isLoopReturnEdge(edge, props.nodes || []);
          return { ...edge, hidden: hidden.has(edge.source) || hidden.has(edge.target),
            data: { ...(edge.data && typeof edge.data === "object" ? edge.data : {}), loopReturn: returning },
            label: edge.label || (returning ? edge.sourceHandle === "done" ? "done → continue" : "continue"
              : edge.sourceHandle === "loop" ? "batch" : edge.sourceHandle === "done" ? "done" : undefined),
            style: { ...(edge.style && typeof edge.style === "object" ? edge.style : {}), ...(returning ? { strokeDasharray: "5 4" } : {}) },
            type: returning || onInsert && props.nodes?.find(node => node.id === edge.target)?.data.kind !== "errorHandler" ? "workflow" : edge.type,
          };
        })}
      >
        <FitCanvas container={container} enabled={autoFitOnResize} />
        <FollowExecution id={followNodeId} /><FollowExecution id={focusRequest ? focusNodeId : undefined} request={focusRequest} />
        <Background gap={22} size={1} />
        <Controls showInteractive={false}>{(props.nodes?.length || 0)>6 && <FitReadableView/>}{focusNodeId && <FocusSelectedStep id={focusNodeId} />}</Controls>
        <MiniMap pannable zoomable nodeColor="var(--studio-accent)" />
      </ReactFlow>
    </div></ConnectedPortsContext.Provider></InsertionContext.Provider></LoopPresentation.Provider>
  );
}
