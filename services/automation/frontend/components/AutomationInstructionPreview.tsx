import type { ReactNode } from "react";
import type { StepApiRequest } from "@hellotest/platform/frontend/src/types";
import { formatAutomationSourceLines, stripAutomationSettingsComments } from "../lib/automationInstructions";
import { buildReadableAutomationInstructions, readableApiInstructions, type AutomationReadableContext, type ReadableAutomationInstruction } from "../lib/automationReadableInstructions";
import { validAutomationInstructionMapping } from "../../shared/automationInstructionMapping.mjs";

export function automationProgramLines(code: string) {
  return formatAutomationSourceLines(stripAutomationSettingsComments(code)).replace(/\r\n/g, "\n").split("\n")
    .filter((line, index, lines) => line.trim() || (index > 0 && index < lines.length - 1));
}

function readableSection(code:string,context:AutomationReadableContext | undefined, stepId:string | undefined, mapping:unknown) {
  const decoded = buildReadableAutomationInstructions(code,context);
  if (!stepId || !validAutomationInstructionMapping(mapping,{source:code,stepId})) return decoded;
  const range = ({start,end}:{start:number;end:number}) => start + ":" + end;
  const mapped = new Map(mapping.operations.map((operation,index) => [range(operation),{
    operation, instruction:mapping.instructions[index]
  }]));
  const counts = new Map<string,number>();
  for (const row of decoded) if (row.sourceRange) {
    const key=range(row.sourceRange);counts.set(key,(counts.get(key) || 0)+1);
  }
  return decoded.map((row):ReadableAutomationInstruction => {
    if (!row.sourceRange) return row;
    const key=range(row.sourceRange), result=mapped.get(key);
    if (!result || counts.get(key)!==1) return row;
    const {operation,instruction}=result;
    if (!hasReadableDescription(instruction,code.slice(operation.start,operation.end))) return row;
    return {...row,...instruction,text:[instruction.label,...instruction.args].join(" ")};
  });
}

function hasReadableDescription(instruction:{label:string;args:string[];detail?:string}, source:string) {
  if (/^(?:describe operation|run custom code|review source)$/i.test(instruction.label.trim())) return false;
  const normalized=source.replace(/\s+/g," ").trim();
  return [instruction.label,...instruction.args,instruction.detail].every(value => {
    if (!value) return true;
    const text=value.replace(/\s+/g," ").trim();
    return (!normalized || !text.includes(normalized)) &&
      !/^(?:await\s+|(?:let|const|var|function|import|export)\s+|(?:if|for|while)\s*\(|\{\s*(?:["'][^"']+["']|[\w$]+)\s*:|[\w$]+(?:\.[\w$]+)*\()/i.test(text) &&
      !/\b(?:page|playwrightPage|web|driver|expect|params|api|test)\s*(?:\.\w+\s*(?:\(|\.)|\[["'])|\bexpect\(|\x60{3}/.test(text);
  });
}

export function AutomationInstructionPreview({ code, apiRequest, sectionName, emptyAction, view = "instructions", renderArgument, context, stepId, instructionMapping }: {
  code: string;
  apiRequest?: StepApiRequest | null;
  sectionName: string;
  emptyAction?: ReactNode;
  view?: "instructions" | "source";
  renderArgument?: (argument: string) => ReactNode;
  context?: AutomationReadableContext;
  stepId?: string;
  instructionMapping?: unknown;
}) {
  const structuredApi = !code.trim() && apiRequest?.url?.trim();
  if (view === "instructions") {
    const instructions = structuredApi ? readableApiInstructions(apiRequest!) : readableSection(code,context,stepId,instructionMapping);
    if (!instructions.length) return <div className="automation-instruction-empty"><span>{code.trim() ? "No business instructions in this section" : "No instructions yet"}</span>{emptyAction}</div>;
    return <div className="automation-instruction-source" aria-label={`${sectionName} ${structuredApi ? "API request" : "instructions"}`} role="region" tabIndex={0}>
      {instructions.map((instruction,index) => <div className="automation-instruction-line" data-instruction-kind={instruction.kind} key={index}>
        <span className="automation-line-number" aria-hidden="true">{index+1}</span><code className="automation-instruction-readable" style={{paddingInlineStart:12+instruction.depth*16}}><strong>{instruction.label}</strong>{instruction.args.map((argument,at)=><span key={at}>{renderArgument ? renderArgument(argument) : argument}</span>)}{instruction.detail ? <small className="automation-instruction-explanation">{instruction.detail}</small> : null}</code>
      </div>)}
    </div>;
  }
  const lines = structuredApi ? JSON.stringify(apiRequest || {}, null, 2).split("\n")
    : automationProgramLines(code);
  if (!lines.some((line) => line.trim())) return <div className="automation-instruction-empty"><span className="automation-line-number" aria-hidden="true">1</span><span>No instructions yet</span>{emptyAction}</div>;
  return <div className="automation-instruction-source" aria-label={`${sectionName} ${structuredApi ? "API request" : "implementation"}`} role="region" tabIndex={0}>
    {lines.map((line, index) => {
      const call = line.match(/^(\s*(?:await\s+)?)([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)(\s*\(.*)$/);
      return <div className={`automation-instruction-line${/^\s*\/\//.test(line) ? " is-comment" : ""}`} key={index}>
        <span className="automation-line-number" aria-hidden="true">{index + 1}</span>
        <code>{call ? <><span className="automation-instruction-await">{call[1]}</span><span className="automation-instruction-keyword">{call[2]}</span>{call[3]}</> : line || " "}</code>
      </div>;
    })}
  </div>;
}
