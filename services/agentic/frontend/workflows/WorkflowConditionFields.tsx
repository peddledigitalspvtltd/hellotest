import { useId, useRef, useState } from "react";
import type { AgenticWorkflowNodeData } from "@hellotest/platform/frontend/src/types";
import "./WorkflowConditionFields.css";

type Comparison = {
  conditionPath?: string;
  conditionOperator?: string;
  conditionValue?: string;
};
const unary = new Set(["exists", "notExists", "isEmpty", "notEmpty", "isTrue", "isFalse"]);
const comparisons = [
  ["equals", "Equals"], ["notEquals", "Does not equal"],
  ["exists", "Exists"], ["notExists", "Does not exist"],
  ["isEmpty", "Is empty"], ["notEmpty", "Is not empty"],
  ["isTrue", "Is true"], ["isFalse", "Is false"],
  ["contains", "Contains"], ["notContains", "Does not contain"],
  ["startsWith", "Starts with"], ["endsWith", "Ends with"],
  ["greater", "Greater than"], ["greaterOrEqual", "Greater than or equal"],
  ["less", "Less than"], ["lessOrEqual", "Less than or equal"],
] as const;
const initial: Comparison = { conditionPath: "input.status", conditionOperator: "equals", conditionValue: '"passed"' };

type ValueType = "text" | "number" | "boolean" | "null" | "json";
const initialValues: Record<ValueType, string> = { text: '""', number: "0", boolean: "true", null: "null", json: "{}" };

function parsedValue(value: string): { type: ValueType; value?: unknown } {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed === "string") return { type: "text", value: parsed };
    if (typeof parsed === "number" && Number.isFinite(parsed)) return { type: "number", value: parsed };
    if (typeof parsed === "boolean") return { type: "boolean", value: parsed };
    if (parsed === null) return { type: "null", value: null };
    if (typeof parsed === "object") return { type: "json", value: parsed };
  } catch { /* Keep legacy values editable in JSON mode. */ }
  return { type: "json" };
}

function ComparisonValue({ value, suffix, onChange }: { value: string; suffix: string; onChange: (value: string) => void }) {
  const id = useId();
  const parsed = parsedValue(value || "true");
  const [draft, setDraft] = useState<{type: ValueType; value: string; input?: string}>();
  const current = draft?.value === value ? draft : undefined;
  const type = current?.type ?? parsed.type;
  const update = (nextType: ValueType, nextValue: string, input?: string) => {
    setDraft({ type: nextType, value: nextValue, input });
    onChange(nextValue);
  };
  const invalid = type === "number" ? parsed.type !== "number" : type === "json" && parsed.value === undefined;
  return <>
    <label>
      <span>Value type</span>
      <select aria-label={`Value type${suffix}`} value={type} onChange={event => {
        const nextType = event.target.value as ValueType;
        let nextValue = initialValues[nextType];
        if (parsed.type === nextType || nextType === "json" && parsed.value !== undefined) nextValue = value || "true";
        if (nextType === "text" && (parsed.type === "number" || parsed.type === "boolean")) nextValue = JSON.stringify(String(parsed.value));
        if ((nextType === "number" || nextType === "boolean") && typeof parsed.value === "string" && parsedValue(parsed.value).type === nextType) nextValue = parsed.value;
        update(nextType, nextValue);
      }}>
        <option value="text">Text</option>
        <option value="number">Number</option>
        <option value="boolean">Boolean</option>
        <option value="null">Null</option>
        <option value="json">JSON (advanced)</option>
      </select>
    </label>
    {type === "text" && <label>
      <span>Compare with text</span>
      <input aria-label={`Compare with text${suffix}`} value={typeof parsed.value === "string" ? parsed.value : ""}
        onChange={event => update(type, JSON.stringify(event.target.value))} />
    </label>}
    {type === "boolean" && <label>
      <span>Compare with Boolean</span>
      <select aria-label={`Compare with Boolean${suffix}`} value={String(parsed.value)} onChange={event => update(type, event.target.value)}>
        <option value="true">True</option>
        <option value="false">False</option>
      </select>
    </label>}
    {(type === "number" || type === "json") && <label>
      <span>{type === "number" ? "Compare with number" : "Compare with JSON"}</span>
      <input aria-label={`${type === "number" ? "Compare with number" : "Compare with JSON"}${suffix}`} value={current?.input ?? value}
        inputMode={type === "number" ? "decimal" : undefined} spellCheck={false}
        aria-invalid={invalid || undefined} aria-describedby={invalid ? id : undefined}
        onChange={event => {
          const input = event.target.value;
          if (!input || type === "number" && parsedValue(input).type !== "number") update(type, " ", input);
          else update(type, input);
        }} />
      {invalid && <small id={id} className="workflow-condition-error">
        {type === "number" ? "Enter a number such as -2 or 0.5." : 'Enter JSON, such as "passed", 3, or true.'}
      </small>}
    </label>}
  </>;
}

export function WorkflowConditionFields({ data, onChange, defaultPath = "input.status", routingHint = true }: {
  data: AgenticWorkflowNodeData;
  onChange: (patch: Partial<AgenticWorkflowNodeData>) => void;
  defaultPath?: string;
  routingHint?: boolean;
}) {
  const focusTarget = useRef<number | null>(null);
  const initialRow = { ...initial, conditionPath: defaultPath };
  const rows: Comparison[] = Array.isArray(data.conditions) && data.conditions.length
    ? data.conditions.map(value => value && typeof value === "object" && !Array.isArray(value) ? {
      conditionPath: String(value.conditionPath ?? initialRow.conditionPath),
      conditionOperator: String(value.conditionOperator ?? initial.conditionOperator),
      conditionValue: String(value.conditionValue ?? initial.conditionValue),
    } : { ...initialRow }) : [{
      conditionPath: String(data.conditionPath ?? initialRow.conditionPath),
      conditionOperator: String(data.conditionOperator ?? initial.conditionOperator),
      conditionValue: String(data.conditionValue ?? initial.conditionValue),
    }];
  const grouped = rows.length > 1;
  const save = (next: Comparison[]) => onChange(next.length === 1
    ? { ...next[0], conditions: undefined, conditionCombinator: undefined }
    : { conditions: next, conditionCombinator: data.conditionCombinator === "any" ? "any" : "all" });
  const change = (index: number, patch: Comparison) => save(rows.map((row, position) => position === index ? { ...row, ...patch } : row));
  return <div className="workflow-conditions">
    {grouped ? <label>
      <span>Combine conditions</span>
      <select aria-label="Combine conditions" value={data.conditionCombinator === "any" ? "any" : "all"}
        onChange={event => onChange({ conditionCombinator: event.target.value })}>
        <option value="all">All conditions (AND)</option>
        <option value="any">Any condition (OR)</option>
      </select>
    </label> : null}
    {rows.map((row, index) => {
      const suffix = index ? ` ${index + 1}` : "";
      const operator = row.conditionOperator || "equals";
      return <div className="workflow-condition" role="group" aria-label={`Condition ${index + 1}`} key={index}>
        {grouped ? <div className="workflow-condition-heading">
          <span>Condition {index + 1}</span>
          <button type="button" aria-label={`Remove condition ${index + 1}`} onClick={() => {
            focusTarget.current = Math.min(index, rows.length - 2);
            save(rows.filter((_, position) => position !== index));
          }}>Remove</button>
        </div> : null}
        <label>
          <span>Value path</span>
          <input aria-label={`Value path${suffix}`} value={row.conditionPath ?? ""} placeholder="input.status" spellCheck={false}
            ref={element => { if (element && focusTarget.current === index) { focusTarget.current = null; element.focus(); } }}
            onChange={event => change(index, { conditionPath: event.target.value })} />
        </label>
        <label>
          <span>Comparison</span>
          <select aria-label={`Comparison${suffix}`} value={operator} onChange={event => change(index, { conditionOperator: event.target.value })}>
            {comparisons.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select>
        </label>
        {!unary.has(operator) && <ComparisonValue value={row.conditionValue ?? ""} suffix={suffix}
          onChange={value => change(index, { conditionValue: value })} />}
      </div>;
    })}
    <button type="button" className="workflow-condition-add" disabled={rows.length >= 20}
      onClick={() => { focusTarget.current = rows.length; save([...rows, { ...initialRow }]); }}>Add condition</button>
    {rows.length >= 20 ? <p className="studio-caption">Maximum 20 conditions.</p> : null}
    {routingHint && <p className="studio-caption">Connect true and false to separate branches. The unselected branch is skipped.</p>}
  </div>;
}
