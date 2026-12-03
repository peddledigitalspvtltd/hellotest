import { AsyncLocalStorage } from "node:async_hooks";
import { parse } from "acorn";
import type { HelloTestExecutionStepAutomationDetail } from "../contracts/hellotest.js";

export type AutomationLineResult = NonNullable<HelloTestExecutionStepAutomationDetail["line_results"]>[number];
const traceLocation = new AsyncLocalStorage<Pick<AutomationLineResult, "line" | "attempt">>();
export const currentAutomationTraceLocation = () => traceLocation.getStore();
const recordedHelpers = new Map([
  ["waitForRecordedReadiness", "Check recorded page readiness"],
  ["resolveRecordedTarget", "Resolve the recorded locator"],
  ["waitForRecordedTarget", "Check recorded element readiness"]
]);

function recordedHelperLabel(argument: any): string | undefined {
  const callee = argument.type === "CallExpression" ? argument.callee : undefined;
  if (callee?.type !== "MemberExpression" || callee.object.type !== "Identifier" || callee.object.name !== "web") return;
  return recordedHelpers.get(callee.computed ? callee.property.value : callee.property.name);
}

/** Instrument awaited operations with an AST; comments, strings and multiline expressions stay intact. */
export function instrumentAutomationLines(source: string) {
  let prefix = "async function __hellotest_source__() {\n";
  let tree;
  try { tree = parse(`${prefix}${source}\n}`, { ecmaVersion: "latest", locations: true }); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // Anonymous async wrappers are expressions, not declarations. Keep their original line positions.
    prefix += "(";
    tree = parse(`${prefix}${source}\n)}`, { ecmaVersion: "latest", locations: true });
  }
  const insertions: Array<{ position: number; text: string; order: number }> = [];
  function visit(node: any) {
    if (!node || typeof node !== "object") return;
    if (node.type === "AwaitExpression") {
      const label = recordedHelperLabel(node.argument);
      insertions.push({ position: node.argument.start - prefix.length, text: `__hellotestTrace(${node.loc.start.line - 1}, async () => (`, order: 1 });
      insertions.push({ position: node.argument.end - prefix.length, text: label ? `), ${JSON.stringify(label)})` : "))", order: 0 });
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "loc") continue;
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") visit(value);
    }
  }
  visit(tree);
  let output = source;
  for (const { position, text } of insertions.sort((a, b) => b.position - a.position || a.order - b.order)) output = output.slice(0, position) + text + output.slice(position);
  return output;
}
export function createAutomationLineTracer(results: AutomationLineResult[], attempt: number) {
  return async (line: number, operation: () => Promise<unknown>, label?: string) => {
    const start = Date.now();
    const technical = label ? { kind: "technical" as const, label } : {};
    try {
      const value = await traceLocation.run({ line, attempt }, operation);
      if (results.length < 1000) results.push({ line, status: "passed", duration_ms: Date.now() - start, attempt, ...technical });
      return value;
    } catch (error) {
      const result: AutomationLineResult = { line, status: "failed", duration_ms: Date.now() - start, attempt, ...technical, error: error instanceof Error ? error.message.slice(0, 2000) : "Operation failed" };
      if (results.length >= 1000) results[results.length - 1] = result; else results.push(result);
      if (error instanceof Error) (error as Error & { hellotestLine?: number }).hellotestLine ??= line;
      throw error;
    }
  };
}
