import { parse } from "acorn";
import type { StepApiRequest } from "@hellotest/platform/frontend/src/types";
import { buildAutomationRepositoryFields, type AutomationRepositoryReference } from "./automationKeywordInputs";
import { normalizeStepParameterName, parseStepParameterName, resolveStepParameterText } from "@hellotest/platform/frontend/src/shared/lib/stepParameters";
import { usesExpressionParameterBindings } from "../../shared/automationParameterMode.mjs";

type Ast = { type: string; start: number; end: number; [key: string]: any };
export type AutomationReadableContext = { repository?: AutomationRepositoryReference[]; parameterValues?: Record<string, string>; platform?: string; includeTechnical?: boolean };
export type ReadableAutomationInstruction = { label: string; args: string[]; kind: "action" | "assertion" | "control" | "custom" | "setup"; depth: number; text: string; detail?: string; contexts?: string[]; sourceRange?: {start:number;end:number} };

const parameterKey = (value: string) => normalizeStepParameterName(value);
const parameterToken = (name: string) => parseStepParameterName(name)?.token || name;
const quoted = (value: string) => /^@[tsr]\./i.test(value) ? value : JSON.stringify(value);
const methodName = (node: Ast | undefined): string => node?.type === "MemberExpression" ? String(node.computed ? node.property?.value ?? "" : node.property?.name ?? "") : "";
const unawait = (node: Ast): Ast => node.type === "AwaitExpression" ? node.argument : node;
const identifier = (node: Ast | undefined): string => node?.type === "Identifier" ? node.name : "";
const nodePath = (node: Ast | undefined): string => node?.type === "Identifier" ? node.name : node?.type === "MemberExpression" ? `${nodePath(node.object)}.${methodName(node)}` : "";
const recordedTargetStates: Record<string, string[]> = {
  attached: ["attached"],
  visible: ["attached", "visible"],
  "visible-enabled": ["attached", "visible", "enabled"],
  editable: ["attached", "visible", "enabled", "editable"]
};
const elementWaitLabels: Record<string, string> = {
  attached: "Wait for attached", visible: "Wait for visible", enabled: "Wait for enabled",
  editable: "Wait for editable", hidden: "Wait for hidden", detached: "Wait for absent"
};
const cleanTree = (node: any, pageNames: Set<string>, resolve: (value: string, explicit?: boolean) => string): any => {
  if (typeof node === "bigint") return String(node);
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(item => cleanTree(item, pageNames, resolve));
  if (["Identifier", "MemberExpression"].includes(node.type) && pageNames.has(nodePath(node))) return { type: "Identifier", name: "page" };
  if (node.type === "MemberExpression" && identifier(node.object) === "params" && typeof node.property?.value === "string") {
    const token = parameterToken(node.property.value), resolved = resolve(token, true);
    if (resolved !== token) return { type: "Literal", value: resolved };
  }
  if (node.type === "MemberExpression" && node.computed && node.property?.type === "Literal" && typeof node.property.value === "string") {
    return cleanTree({ ...node, computed: false, property: { type: "Identifier", name: node.property.value } }, pageNames, resolve);
  }
  const normalized = Object.fromEntries(Object.entries(node).filter(([key]) => !["start", "end", "raw"].includes(key)).map(([key, value]) => [key, node.type === "Literal" && key === "value" && typeof value === "string" ? resolve(value) : cleanTree(value, pageNames, resolve)]));
  // Plain locator options have value semantics: spelling/order of distinct keys
  // must not prevent matching the repository's equivalent locator expression.
  if (node.type === "ObjectExpression" && node.properties.every((property: Ast) => property.type === "Property" && property.kind === "init" && !property.computed && !property.method && ["Identifier", "Literal"].includes(property.key?.type))) {
    const names = node.properties.map((property: Ast) => String(property.key.name ?? property.key.value));
    if (new Set(names).size === names.length) normalized.properties = (normalized.properties as any[]).map((property, index) => ({ ...property, key: { type: "Identifier", name: names[index] } })).sort((left, right) => left.key.name.localeCompare(right.key.name));
  }
  return normalized;
};

/** Presentation only: decode parsed calls without evaluating source or changing executable instructions. */
export function buildReadableAutomationInstructions(code: string, context: AutomationReadableContext = {}): ReadableAutomationInstruction[] {
  if (!code.trim()) return [];
  const rows: ReadableAutomationInstruction[] = [];
  const pageNames = new Set(["page", "playwrightPage", "bindings.page", "bindings.playwrightPage"]), testNames = new Set(["test", "it"]), expectNames = new Set(["expect"]), namespaces = new Set<string>();
  const aliases = new Map<string, Ast>();
  const popupPages = new Map<string, string>();
  const runtimeParameters = new Set<string>();
  const parameterValues = Object.fromEntries(Object.entries(context.parameterValues || {}).map(([key, value]) => [parameterKey(key), value]));
  const explicitBindings = usesExpressionParameterBindings(code);
  const resolve = (value: string, explicit = false) => explicitBindings && !explicit ? value : resolveStepParameterText(value, parameterValues);
  const quoteValue = (value: string, node?: Ast) => explicitBindings && (node?.type === "Literal" || node?.type === "TemplateLiteral") ? JSON.stringify(value) : quoted(value);
  const fields = buildAutomationRepositoryFields(context.repository || []).map(field => ({ ...field, semantic: "" }));
  const pageLabel = (node: Ast | undefined, seen = new Set<string>()): string | undefined => {
    if (!node) return;
    if (pageNames.has(nodePath(node))) return "Page";
    if (node.type !== "Identifier" || seen.has(node.name)) return;
    return popupPages.get(node.name) || pageLabel(aliases.get(node.name), new Set([...seen, node.name]));
  };
  const isPage = (node: Ast | undefined) => Boolean(pageLabel(node));
  const canonical = (node: Ast) => JSON.stringify(cleanTree(node, new Set([...pageNames, ...[...aliases.keys()]
    .filter(name => pageLabel({ type: "Identifier", name, start: 0, end: 0 }) === "Page")]), resolve));
  const recordedLocatorOptions = (node: Ast): Ast[] | undefined => {
    if (node.type !== "CallExpression" || node.optional || node.callee.type !== "MemberExpression" || node.callee.computed
      || node.callee.optional || methodName(node.callee) !== "resolveRecordedTarget" || identifier(node.callee.object) !== "web" || node.arguments.length !== 1) return;
    const candidates = node.arguments[0];
    if (candidates?.type === "ArrayExpression" && candidates.elements.length >= 2 && candidates.elements.length <= 4
      && candidates.elements.every((candidate: Ast | null) => candidate?.type === "CallExpression")) return candidates.elements;
  };
  const fieldFor = (value: string, expression?: Ast) => {
    const target = resolve(value);
    const referenceKey = target.trim().toLowerCase();
    const canonicalField = fields.find(field => field.reference === target) || fields.find(field => field.reference.toLowerCase() === referenceKey);
    if (canonicalField) return canonicalField.reference;
    const aliasMatches = fields.filter(field => field.aliases.some(alias => alias.toLowerCase() === referenceKey));
    if (aliasMatches.length) return aliasMatches.length === 1 ? aliasMatches[0].reference : "";
    const direct = fields.filter(field => field.locator === target);
    if (direct.length === 1) return direct[0].reference;
    if (expression) {
      const key = canonical(expression);
      const matches = fields.filter(field => field.semantic === key);
      if (matches.length === 1) return matches[0].reference;
    }
    const named = fields.filter(field => field.objectName.toLowerCase() === referenceKey);
    if (named.length === 1) return named[0].reference;
    return "";
  };
  const value = (node: Ast | undefined, target = false, seen = new Set<string>()): string => {
    if (!node) return "";
    if (node.type === "Literal") return node.value === null ? "" : target ? resolve(String(node.value)) : String(node.value);
    if (node.type === "TemplateLiteral" && !node.expressions.length) return target ? resolve(node.quasis.map((part: any) => part.value.cooked ?? part.value.raw).join("")) : node.quasis.map((part: any) => part.value.cooked ?? part.value.raw).join("");
    if (node.type === "MemberExpression" && identifier(node.object) === "params") {
      const name = node.computed ? node.property?.value : node.property?.name;
      if (typeof name === "string") return runtimeParameters.has(parameterKey(name)) ? `runtime parameter ${name.replace(/^@/, "")} (see Source)` : target ? parameterValues[parameterKey(name)] ?? parameterToken(name) : parameterToken(name);
    }
    if (node.type === "Identifier") {
      if (node.name === "undefined") return "";
      if (aliases.has(node.name) && !seen.has(node.name)) return value(aliases.get(node.name), target, new Set([...seen, node.name]));
      return node.name;
    }
    if (node.type === "CallExpression" && ["Number", "String", "Boolean"].includes(identifier(node.callee))) return value(node.arguments[0], target, seen);
    if (node.type === "UnaryExpression") return node.operator === "!" ? `not ${value(node.argument, target, seen)}` : `${node.operator}${value(node.argument, target, seen)}`;
    if (["BinaryExpression", "LogicalExpression"].includes(node.type)) {
      const operators: Record<string, string> = { "===": "equals", "==": "equals", "!==": "does not equal", "!=": "does not equal", ">": "is greater than", "<": "is less than", ">=": "is at least", "<=": "is at most", "&&": "and", "||": "or" };
      return `${value(node.left, target, seen)} ${operators[node.operator] || node.operator} ${value(node.right, target, seen)}`;
    }
    if (node.type === "MemberExpression") return `${value(node.object, target, seen)} ${node.computed ? value(node.property, target, seen) : node.property?.name || "value"}`;
    if (node.type === "ArrayExpression") return node.elements.map((item: Ast) => value(item, target, seen)).join(", ");
    if (node.type === "TemplateLiteral") return node.quasis.map((part: any, index: number) => (part.value.cooked ?? part.value.raw) + (node.expressions[index] ? `{${value(node.expressions[index], target, seen)}}` : "")).join("");
    return "calculated value (see Source)";
  };
  const targetFor = (original: Ast | undefined, seen = new Set<string>()): string => {
    if (!original) return "Page";
    const node = unawait(original);
    const page = pageLabel(node);
    if (page) return page;
    if (node.type === "Identifier" && aliases.has(node.name) && !seen.has(node.name)) return targetFor(aliases.get(node.name), new Set([...seen, node.name]));
    const recordedLocators = recordedLocatorOptions(node);
    if (recordedLocators) return targetFor(recordedLocators[0], seen);
    if (node.type === "CallExpression" && node.callee.type === "MemberExpression") {
      const method = methodName(node.callee), receiver = node.callee.object;
      const exact = fieldFor("", node); if (exact) return exact;
      if (["and", "or"].includes(method) && node.arguments.length === 1) return `(${targetFor(receiver, seen)} ${method} ${targetFor(node.arguments[0], seen)})`;
      if (["first", "last", "nth"].includes(method)) return `${targetFor(receiver, seen)} (${method === "nth" ? `item ${Number(value(node.arguments[0])) + 1}` : method})`;
      const unscoped = pageLabel(receiver) === "Page" || identifier(receiver) === "driver";
      if (["locator", "$", "$$"].includes(method)) {
        const selector = value(node.arguments[0], true);
        return (unscoped ? fieldFor(selector) : "") || (unscoped ? selector || "configured field" : `${targetFor(receiver, seen)} → ${selector || "configured field"}`);
      }
      if (method === "frameLocator") {
        const frame = `iframe ${value(node.arguments[0], true) || "configured frame"}`;
        return unscoped ? frame : `${targetFor(receiver, seen)} → ${frame}`;
      }
      if (method === "contentFrame") return `iframe ${targetFor(receiver, seen)}`;
      if (method === "filter") {
        const options = node.arguments[0];
        const filters = options?.type === "ObjectExpression" ? options.properties.map((property: Ast) => {
          const key = property.key?.name || property.key?.value;
          return key === "hasText" ? `with text ${quoteValue(value(property.value, true), property.value)}` : key === "hasNotText" ? `without text ${quoteValue(value(property.value, true), property.value)}`
            : key === "has" ? `containing ${targetFor(property.value, seen)}` : key === "hasNot" ? `without ${targetFor(property.value, seen)}` : "with configured filter (see Source)";
        }) : ["with configured filter (see Source)"];
        return [targetFor(receiver, seen), ...filters].join(" ");
      }
      const methods: Record<string, string> = { getByRole: "role", getByLabel: "field", getByPlaceholder: "field", getByText: "text", getByTestId: "test ID", getByTitle: "title", getByAltText: "image" };
      if (method in methods) {
        const name = method === "getByRole" ? node.arguments[1]?.properties?.find((property: Ast) => (property.key?.name || property.key?.value) === "name")?.value : node.arguments[0];
        const description = value(name, true), role = method === "getByRole" ? value(node.arguments[0], true) : methods[method];
        const target = [description, role].filter(Boolean).join(" ") || "configured field";
        return unscoped ? target : `${targetFor(receiver, seen)} → ${target}`;
      }
    }
    const raw = value(node, true);
    return fieldFor(raw) || (pageNames.has(raw) ? "Page" : raw || "configured field");
  };
  const isLocator = (original: Ast | undefined, seen = new Set<string>()): boolean => {
    if (!original) return false;
    const node = unawait(original);
    if (node.type === "Identifier" && aliases.has(node.name) && !seen.has(node.name)) return isLocator(aliases.get(node.name), new Set([...seen, node.name]));
    const recordedLocators = recordedLocatorOptions(node);
    if (recordedLocators) return recordedLocators.every(candidate => isLocator(candidate, seen));
    if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression") return false;
    const method = methodName(node.callee), receiver = node.callee.object;
    return ["locator", "$", "$$", "getByRole", "getByLabel", "getByPlaceholder", "getByText", "getByTestId", "getByTitle", "getByAltText", "first", "last", "nth", "and", "or", "filter", "frameLocator", "contentFrame"].includes(method)
      && (isPage(receiver) || identifier(receiver) === "driver" || isLocator(receiver, seen));
  };
  const add = (label: string, args: string[], kind: ReadableAutomationInstruction["kind"], depth: number, contexts: string[], text?: string, detail?: string) => rows.push({ label, args: args.filter(Boolean), kind, depth, contexts: [...contexts], text: text || [label, ...args.filter(Boolean)].join(" "), ...(detail ? { detail } : {}) });
  const optionValue = (node: Ast | undefined, name: string) => node?.type === "ObjectExpression" ? node.properties.find((property: Ast) => property.type === "Property" && !property.computed && (property.key?.name ?? property.key?.value) === name)?.value : undefined;
  const selection = (node: Ast | undefined): string => {
    if (node?.type === "ArrayExpression") return node.elements.map(selection).join(", ") || "no options";
    if (node?.type !== "ObjectExpression") return quoteValue(value(node), node);
    const criteria = ["label", "value", "index"].flatMap(name => {
      const option = optionValue(node, name);
      if (!option) return [];
      return [name === "index" && typeof option.value === "number" ? `option ${option.value + 1}` : `${name} ${quoteValue(value(option), option)}`];
    });
    return criteria.join(" and ") || "configured option";
  };
  const expectedLiteral = (node: Ast | undefined) => Boolean(node && (node.type === "Literal" && typeof node.value === "string"
    || node.type === "MemberExpression" && identifier(node.object) === "params" && node.computed && node.property?.type === "Literal" && typeof node.property.value === "string"));
  const zeroArgumentRead = (node: Ast | undefined, method: string): Ast | null => {
    const call = node?.type === "AwaitExpression" ? node.argument : node;
    return call?.type === "CallExpression" && !call.optional && call.callee.type === "MemberExpression" && !call.callee.computed && !call.callee.optional && methodName(call.callee) === method && call.arguments.length === 0 ? call.callee.object : null;
  };
  const normalizedTextRead = (node: Ast | undefined): Ast | null => {
    const replaced = zeroArgumentRead(node, "trim");
    if (replaced?.type !== "CallExpression" || replaced.optional || replaced.callee.type !== "MemberExpression" || replaced.callee.computed || replaced.callee.optional || methodName(replaced.callee) !== "replace" || replaced.arguments.length !== 2
      || replaced.arguments[0]?.regex?.pattern !== "\\s+" || replaced.arguments[0]?.regex?.flags !== "g" || replaced.arguments[1]?.type !== "Literal" || replaced.arguments[1].value !== " ") return null;
    return zeroArgumentRead(replaced.callee.object, "innerText");
  };
  const normalizedExpected = (node: Ast | undefined): Ast | null => {
    if (expectedLiteral(node)) return node!;
    const replaced = zeroArgumentRead(node, "trim");
    if (replaced?.type !== "CallExpression" || replaced.optional || replaced.callee.type !== "MemberExpression" || replaced.callee.computed || replaced.callee.optional || methodName(replaced.callee) !== "replace" || replaced.arguments.length !== 2
      || replaced.arguments[0]?.regex?.pattern !== "\\s+" || replaced.arguments[0]?.regex?.flags !== "g" || replaced.arguments[1]?.value !== " ") return null;
    const string = replaced.callee.object;
    return string?.type === "CallExpression" && !string.optional && identifier(string.callee) === "String" && string.arguments.length === 1 && expectedLiteral(string.arguments[0]) ? string.arguments[0] : null;
  };
  // This is presentation for the compiler's closed read predicates. Unknown
  // callbacks remain explicit custom source; no callback is evaluated here.
  const pollDescription = (poll: Ast, matcher: string, args: Ast[]): string | null => {
    const callback = poll.arguments[0];
    if (poll.arguments.length !== 1 || callback?.type !== "ArrowFunctionExpression" || callback.params.length || callback.body.type === "BlockStatement" || args.length !== 1) return null;
    const body = callback.body;
    for (const [method, label] of [["url", "Page URL"], ["title", "Page title"]]) {
      const target = zeroArgumentRead(body, method);
      if (target && isPage(target) && expectedLiteral(args[0]) && (matcher === "toBe" || method === "url" && matcher === "toContain")) return `${label} ${matcher === "toContain" ? "contains" : "equals"} ${quoteValue(value(args[0]), args[0])}`;
    }
    if (matcher !== "toBe" || args[0].type !== "Literal" || args[0].value !== true || body.type !== "LogicalExpression" || body.operator !== "&&") return null;
    const visible = zeroArgumentRead(body.left, "isVisible");
    if (!visible || !isLocator(visible)) return null;
    const comparison = body.right;
    const contains = comparison.type === "CallExpression" && !comparison.optional && comparison.callee.type === "MemberExpression" && !comparison.callee.computed && !comparison.callee.optional && methodName(comparison.callee) === "includes" && comparison.arguments.length === 1;
    if (!contains && (comparison.type !== "BinaryExpression" || comparison.operator !== "===")) return null;
    const target = normalizedTextRead(contains ? comparison.callee.object : comparison.left);
    const expected = normalizedExpected(contains ? comparison.arguments[0] : comparison.right);
    if (!target || !expected || code.slice(target.start, target.end) !== code.slice(visible.start, visible.end)) return null;
    return `${targetFor(target)} is visible and rendered text ${contains ? "contains" : "equals"} ${quoteValue(value(expected), expected)}`;
  };
  const callAction = (original: Ast, depth: number, contexts: string[], savedAs = ""): boolean => {
    const call = unawait(original); if (call.type !== "CallExpression") return false;
    const callee = call.callee, method = methodName(callee), receiver = callee.object;
    const root = identifier(receiver), helper = ["web", "api", "mobile", "android", "ios"].includes(root);
    const nativePage = isPage(receiver), keyboard = methodName(receiver) === "keyboard" && isPage(receiver.object);
    const args: Ast[] = call.arguments || [];
    const expectCall = receiver?.type === "MemberExpression" && methodName(receiver) === "not" ? receiver.object : receiver;
    const poll = expectCall?.type === "CallExpression" && expectCall.callee.type === "MemberExpression" && !expectCall.callee.computed && !expectCall.callee.optional && methodName(expectCall.callee) === "poll"
      && (expectNames.has(identifier(expectCall.callee.object)) || namespaces.has(identifier(expectCall.callee.object?.object)) && methodName(expectCall.callee.object) === "expect");
    if (poll) {
      const description = receiver === expectCall ? pollDescription(expectCall, method, args) : null;
      if (description) add("Poll until condition", [description], "assertion", depth, contexts);
      else add("Run custom code poll", [], "custom", depth, contexts, undefined, "Custom polling source is retained. Review Source for its callback, predicate and timeout.");
      return true;
    }
    const soft = expectCall?.type === "CallExpression" && methodName(expectCall.callee) === "soft"
      && (expectNames.has(identifier(expectCall.callee.object)) || namespaces.has(identifier(expectCall.callee.object?.object)) && methodName(expectCall.callee.object) === "expect");
    const assertion = expectCall?.type === "CallExpression" && (soft || expectNames.has(identifier(expectCall.callee)) || namespaces.has(identifier(expectCall.callee.object)) && methodName(expectCall.callee) === "expect");
    if (assertion) {
      const target = targetFor(expectCall.arguments[0]), not = receiver !== expectCall;
      const labels: Record<string, string> = { toBeVisible: "Verify visible", toBeHidden: "Verify hidden", toBeEnabled: "Verify enabled", toBeDisabled: "Verify disabled", toBeAttached: "Verify attached", toBeEditable: "Verify editable", toBeEmpty: "Verify empty", toBeFocused: "Verify focused", toBeInViewport: "Verify in viewport", toHaveText: "Verify text", toContainText: "Verify text contains", toHaveValue: "Verify value", toHaveValues: "Verify selected values", toHaveURL: "Verify URL", toHaveTitle: "Verify page title", toHaveCount: "Verify count", toHaveAttribute: "Verify attribute", toHaveClass: "Verify class", toHaveCSS: "Verify CSS", toHaveId: "Verify ID", toHaveJSProperty: "Verify property", toHaveRole: "Verify role", toHaveAccessibleName: "Verify accessible name", toHaveAccessibleDescription: "Verify accessible description", toHaveScreenshot: "Verify screenshot", toBeChecked: "Verify checked", toEqual: "Verify equals", toStrictEqual: "Verify strictly equals", toBe: "Verify equals", toBeTruthy: "Verify true", toBeFalsy: "Verify false", toBeNull: "Verify null", toBeUndefined: "Verify undefined", toBeDefined: "Verify defined", toBeGreaterThan: "Verify greater than", toBeGreaterThanOrEqual: "Verify at least", toBeLessThan: "Verify less than", toBeLessThanOrEqual: "Verify at most", toContain: "Verify contains", toMatch: "Verify matches", toHaveLength: "Verify length" };
      if (!labels[method]) return false;
      add(`${labels[method]}${soft ? " (soft)" : ""}${not ? " (not)" : ""}`, [target, ...args.map(argument => value(argument))], "assertion", depth, contexts);return true;
    }
    const locatorReceiver = isLocator(receiver);
    if (!helper && !nativePage && !keyboard && !locatorReceiver) return false;
    const locatorTarget = helper || nativePage ? targetFor(args[0]) : targetFor(receiver);
    const supplied = helper || nativePage ? args[1] : args[0];
    const target = keyboard ? `${targetFor(receiver.object)} keyboard` : locatorTarget;
    const suffix = savedAs ? `Save as ${savedAs}` : "";
    const recordedLocators = recordedLocatorOptions(call);
    if (recordedLocators?.every(candidate => isLocator(candidate))) {
      if (context.includeTechnical) add("Find recorded field", [targetFor(recordedLocators[0])], "setup", depth, contexts, undefined,
        `Checks ${recordedLocators.length} recorded selectors and stops if they identify different elements.`);
      return true;
    }
    if (root === "web" && method === "waitForRecordedTarget" && args[1]?.type === "Literal" && typeof args[1].value === "string") {
      const states = Object.prototype.hasOwnProperty.call(recordedTargetStates, args[1].value) && recordedTargetStates[args[1].value];
      if (!states || !isLocator(args[0])) return false;
      if (context.includeTechnical) for (const state of states) add(elementWaitLabels[state], [target], "action", depth, contexts, `Wait for ${target} to be ${state}`);
      return true;
    }
    if (root === "web" && method === "waitForRecordedReadiness" && !args.length) {
      if (!context.includeTechnical) return true;
      const detail = "Continues if the configured readiness allowance expires.";
      add("Wait for DOM content", [], "action", depth, contexts, undefined, detail);
      add("Wait for network idle", [], "action", depth, contexts, undefined, detail);
      add("Wait for loading indicator to be absent", [], "action", depth, contexts, undefined, "Applies when the application reports it is loading.");
      return true;
    }
    const basic: Record<string, string> = { click: "Click", dblclick: "Double click", rightClick: "Right click", hover: "Hover", tap: "Tap", doubleTap: "Double tap", longPress: "Long press", clear: "Clear", check: "Check", uncheck: "Uncheck", focus: "Focus", scrollIntoViewIfNeeded: "Scroll to", scrollIntoView: "Scroll to" };
    if (method in basic) {
      const options = helper || nativePage ? args[1] : args[0];
      const setting = (name: string) => options?.type === "ObjectExpression" ? options.properties.find((property: Ast) => (property.key?.name || property.key?.value) === name)?.value : undefined;
      const label = method === "click" && value(setting("button")) === "right" ? "Right click" : method === "click" && value(setting("clickCount")) === "2" ? "Double click" : basic[method];
      add(label, [target, suffix], "action", depth, contexts, undefined, options ? "Action options are retained in Source." : undefined);return true;
    }
    if (["fill", "type", "setValue", "addValue", "pressSequentially"].includes(method)) { const content = value(supplied);add("Type", [target, content || '""', suffix], "action", depth, contexts, `Type ${quoteValue(content, supplied)} into ${target}${suffix ? `; ${suffix}` : ""}`);return true; }
    if (method === "press") { const keyNode = keyboard ? args[0] : supplied; const key = value(keyNode);add("Press", [key, target], "action", depth, contexts, `Press ${quoteValue(key, keyNode)} in ${target}`);return true; }
    if (["select", "selectOption"].includes(method)) {
      const description = selection(supplied);
      add("Select", [target, description], "action", depth, contexts, `Select ${description} in ${target}`);
      return true;
    }
    if (method === "waitForSelector" || method === "waitFor" && locatorReceiver) {
      const condition = method === "waitForSelector" ? args[1] : args[0];
      const stateOption = condition?.type === "Literal" ? condition : optionValue(condition, "state");
      const defaultVisible = !condition || condition.type === "ObjectExpression" && !stateOption && condition.properties.every((property: Ast) => property.type === "Property" && !property.computed);
      const state = stateOption?.type === "Literal" && typeof stateOption.value === "string" ? stateOption.value : defaultVisible ? "visible" : "";
      const label = Object.prototype.hasOwnProperty.call(elementWaitLabels, state) ? elementWaitLabels[state] : "Wait for element";
      const conditionText = state === "detached" ? "absent from the DOM" : state;
      add(label, [target], "action", depth, contexts, conditionText ? `Wait for ${target} to be ${conditionText}` : undefined, conditionText ? undefined : "The wait condition is retained in Source.");
      return true;
    }
    if (method === "close" && nativePage && pageLabel(receiver) !== "Page" && !args.length) {
      add("Close", [targetFor(receiver)], "action", depth, contexts);
      return true;
    }
    if (["goto", "openTab", "switchTab", "closeTab", "waitForCurrentTabClosed", "reload", "goBack", "goForward", "waitForLoadState", "waitForURL", "wait", "waitForTimeout", "pause"].includes(method)) {
      const labels: Record<string, string> = { goto: "Open URL", openTab: "Open tab", switchTab: "Switch tab", closeTab: "Close tab", waitForCurrentTabClosed: "Wait for tab to close", reload: "Reload page", goBack: "Go back", goForward: "Go forward", waitForLoadState: "Wait for page", waitForURL: "Wait for URL", wait: "Wait", waitForTimeout: "Wait", pause: "Wait" };
      const scope = nativePage && pageLabel(receiver) !== "Page" ? `in ${targetFor(receiver)}` : "";
      add(labels[method], [value(args[0]), scope, suffix], "action", depth, contexts);return true;
    }
    if (/^expect(?:Text|Visible|Hidden|Enabled|Displayed|NotDisplayed|Value|Url|Status|Json)$/.test(method)) {
      const labels: Record<string, string> = { expectText: "Verify text", expectVisible: "Verify visible", expectHidden: "Verify hidden", expectEnabled: "Verify enabled", expectDisplayed: "Verify visible", expectNotDisplayed: "Verify hidden", expectValue: "Verify value", expectUrl: "Verify URL", expectStatus: "Verify status", expectJson: "Verify JSON" };
      const contents = method === "expectText" && args.length === 1 ? ["Page", value(args[0])] : [method === "expectStatus" || method === "expectUrl" ? value(args[0]) : target, value(args[1])];
      add(labels[method], contents, "assertion", depth, contexts);return true;
    }
    if (["captureText", "captureValue", "text", "value", "innerText", "inputValue"].includes(method)) { add(method.toLowerCase().includes("value") ? "Read value" : "Read text", [target, value(supplied), suffix], "action", depth, contexts);return true; }
    if (["uploadFile", "uploadLocalFile", "uploadRemoteFile", "setInputFiles"].includes(method)) { add("Upload file", [target, value(supplied)], "action", depth, contexts);return true; }
    if (method === "screenshot") { add("Take screenshot", [value(args[0])], "action", depth, contexts);return true; }
    if (method === "request" && root === "api") { const property = (name: string) => args[0]?.type === "ObjectExpression" ? args[0].properties.find((item: Ast) => (item.key?.name || item.key?.value) === name)?.value : null;add("Send API request", [value(property("method")), value(property("url") || args[0]), suffix], "action", depth, contexts);return true; }
    if (method === "aiStep") { add("Follow AI instruction", [value(args[0])], "custom", depth, contexts, undefined, "AI-directed behavior; review Source and run evidence.");return true; }
    if (method === "evaluate" || method === "evaluateHandle") { add("Run browser JavaScript", [suffix], "custom", depth, contexts, undefined, "Custom browser behavior; review Source for its complete logic.");return true; }
    return false;
  };
  try {
    const tree = parse(code, { ecmaVersion: "latest", sourceType: "module", allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true }) as unknown as Ast;
    const inspectAliases = (node: Ast) => {
      if (node.type === "ImportDeclaration") {
        for (const specifier of node.specifiers || []) {
          if (["@playwright/test", "playwright/test"].includes(node.source.value)) {
            if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(specifier.local.name);
            if (specifier.imported?.name === "test") testNames.add(specifier.local.name);
            if (specifier.imported?.name === "expect") expectNames.add(specifier.local.name);
          }
        }
      }
      if (node.type === "VariableDeclarator" && node.id.type === "ObjectPattern" && node.init?.type === "CallExpression" && identifier(node.init.callee) === "require" && ["@playwright/test", "playwright/test"].includes(node.init.arguments[0]?.value)) {
        for (const property of node.id.properties) {
          if (property.key?.name === "test") testNames.add(property.value.name);
          if (property.key?.name === "expect") expectNames.add(property.value.name);
        }
      }
      if (["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"].includes(node.type)) {
        if (node.params.length === 1 && node.params[0].type === "Identifier") { pageNames.add(`${node.params[0].name}.page`);pageNames.add(`${node.params[0].name}.playwrightPage`); }
        for (const parameter of node.params || []) for (const property of parameter.type === "ObjectPattern" ? parameter.properties : []) if (["page", "playwrightPage"].includes(property.key?.name) && property.value?.type === "Identifier") pageNames.add(property.value.name);
      }
      for (const item of Object.values(node)) for (const child of Array.isArray(item) ? item : [item]) if (child && typeof child === "object" && "type" in child) inspectAliases(child as Ast);
    };
    inspectAliases(tree);
    for (const field of fields) {
      if (!/^(?:page\.)?(?:getBy\w+|locator)\s*\(/.test(field.locator)) continue;
      try { const parsed = parse(field.locator.replace(/^(?=getBy\w+\s*\(|locator\s*\()/, "page."), { ecmaVersion: "latest" }) as any; field.semantic = canonical(parsed.body[0].expression); } catch { /* Unparseable locators still resolve through their reference. */ }
    }
    const restoreAliases = (snapshot: Map<string, Ast>) => { aliases.clear();snapshot.forEach((initial, name) => aliases.set(name, initial)); };
    const writtenNames = (node: Ast, names = new Set<string>()): Set<string> => {
      if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) return names;
      const target = node.type === "AssignmentExpression" ? node.left : node.type === "UpdateExpression" ? node.argument : node.type === "VariableDeclarator" ? node.id : null;
      if (target?.type === "Identifier") names.add(target.name);
      for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === "object" && "type" in child) writtenNames(child as Ast, names);
      return names;
    };
    const discardUncertainWrites = (node: Ast, snapshot: Map<string, Ast>) => { restoreAliases(snapshot);writtenNames(node).forEach(name => aliases.delete(name)); };
    const visit = (node: Ast, depth = 0, contexts: string[] = []) => {
      const from = rows.length;
      visitNode(node,depth,contexts);
      for (let index=from;index<rows.length;index++) if (!rows[index].sourceRange && node) rows[index].sourceRange={start:node.start,end:node.end};
    };
    const visitNode = (node: Ast, depth: number, contexts: string[]) => {
      if (!node || depth > 30) { add("Run nested custom logic", [], "custom", depth, contexts, undefined, "Review Source for the full nested behavior.");return; }
      if (node.type === "Program") {
        const meaningful = node.body.filter((child: Ast) => !["ImportDeclaration", "EmptyStatement"].includes(child.type));
        const single = meaningful.length === 1 ? meaningful[0] : null;
        const expression = single?.type === "ExpressionStatement" ? single.expression : null;
        const entry = single?.type === "FunctionDeclaration" ? single : expression && ["FunctionExpression", "ArrowFunctionExpression"].includes(expression.type) ? expression
          : expression?.type === "AssignmentExpression" && ["module.exports", "exports.default"].includes(nodePath(expression.left)) && ["FunctionExpression", "ArrowFunctionExpression"].includes(expression.right.type) ? expression.right : null;
        if (entry) { visit(entry.body, depth, contexts);return; }
        node.body.forEach((child: Ast) => visit(child, depth, contexts));return;
      }
      if (node.type === "BlockStatement") {
        const outer = new Map(aliases);
        const outerPopups = new Map(popupPages);
        const locals = node.body.filter((child: Ast) => child.type === "VariableDeclaration" && child.kind !== "var")
          .flatMap((child: Ast) => child.declarations.flatMap(({ id }: Ast) => id.type === "ArrayPattern" ? id.elements.map(identifier) : [identifier(id)])).filter(Boolean);
        (node.body || []).forEach((child: Ast) => visit(child, depth, contexts));
        for (const name of locals) {
          if (outer.has(name)) aliases.set(name, outer.get(name)!); else aliases.delete(name);
          if (outerPopups.has(name)) popupPages.set(name, outerPopups.get(name)!); else popupPages.delete(name);
        }
        return;
      }
      if (node.type === "CallExpression" && callAction(node, depth, contexts)) return;
      if (node.type === "ImportDeclaration") { if (!["@playwright/test", "playwright/test"].includes(node.source.value)) add("Load library", [String(node.source.value)], "setup", depth, contexts);return; }
      if (node.type === "ExportDefaultDeclaration" && ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.declaration.type)) { visit(node.declaration.body, depth, contexts);return; }
      if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) { add("Define helper", [node.id?.name || "custom function"], "setup", depth, contexts, undefined, "The helper's implementation remains in Source; it runs when called.");return; }
      if (node.type === "IfStatement") { const outer = new Map(aliases), condition = value(node.test);add("If", [condition], "control", depth, contexts);visit(node.consequent, depth + 1, [...contexts, `If ${condition}`]);restoreAliases(outer);if (node.alternate) { add("Otherwise", [], "control", depth, contexts);visit(node.alternate, depth + 1, [...contexts, `Otherwise (${condition})`]); }discardUncertainWrites(node, outer);return; }
      if (["ForOfStatement", "ForInStatement", "ForStatement", "WhileStatement", "DoWhileStatement"].includes(node.type)) {
        const label = node.type === "ForOfStatement" || node.type === "ForInStatement" ? "For each" : "Repeat while";
        const condition = node.right ? `${node.left.declarations?.[0]?.id?.name || node.left.name || "item"} in ${value(node.right)}` : node.test ? value(node.test) : "the configured loop continues";
        const outer = new Map(aliases);writtenNames(node).forEach(name => aliases.delete(name));
        add(label, [condition], "control", depth, contexts, undefined, node.type === "ForStatement" ? "Loop initialization and updates remain in Source." : undefined);visit(node.body, depth + 1, [...contexts, `${label} ${condition}`]);discardUncertainWrites(node, outer);return;
      }
      if (node.type === "TryStatement") { const outer = new Map(aliases);add("Try", [], "control", depth, contexts);visit(node.block, depth + 1, [...contexts, "Try"]);discardUncertainWrites(node, outer);if (node.handler) { add("On failure", [], "control", depth, contexts);visit(node.handler.body, depth + 1, [...contexts, "On failure"]); }discardUncertainWrites(node, outer);if (node.finalizer) { add("Always", [], "control", depth, contexts);visit(node.finalizer, depth + 1, [...contexts, "Always"]); }discardUncertainWrites(node, outer);return; }
      if (node.type === "VariableDeclaration") {
        for (const declaration of node.declarations) {
          const name = identifier(declaration.id) || "values", initial = declaration.init;
          const popup = declaration.id.type === "ArrayPattern" && declaration.id.elements.length === 1 && identifier(declaration.id.elements[0]);
          const popupPromise = initial?.type === "AwaitExpression" && initial.argument.type === "CallExpression" ? initial.argument : undefined;
          if (node.kind === "const" && popup && /^popup[1-9]\d*$/.test(popup) && popupPromise && nodePath(popupPromise.callee) === "Promise.all"
            && popupPromise.arguments.length === 1 && popupPromise.arguments[0].type === "ArrayExpression") {
            const [event, trigger, ...other] = popupPromise.arguments[0].elements;
            if (!other.length && event?.type === "CallExpression" && methodName(event.callee) === "waitForEvent"
              && isPage(event.callee.object) && event.arguments.length === 1
              && event.arguments[0].type === "Literal" && event.arguments[0].value === "popup"
              && trigger?.type === "CallExpression" && ["click", "dblclick", "press"].includes(methodName(trigger.callee))
              && callAction(trigger, depth, contexts)) {
              const popupLabel = `Popup ${popup.slice(5)}`;
              popupPages.set(popup, popupLabel);
              const row = rows[rows.length - 1];
              row.args.push(`and open ${popupLabel}`);
              row.text += ` and open ${popupLabel}`;
              continue;
            }
          }
          if (declaration.id.type === "ObjectPattern" && initial?.type === "CallExpression" && identifier(initial.callee) === "require" && ["@playwright/test", "playwright/test"].includes(initial.arguments[0]?.value)) continue;
          if (initial && declaration.id.type === "Identifier") aliases.set(name, initial);
          if (initial && callAction(initial, depth, contexts, name)) continue;
          if (initial && isLocator(initial)) {
            if (context.includeTechnical) add("Find field", [targetFor(initial), "as " + name], "setup", depth, contexts);
            continue;
          }
          add("Set value", [name, initial ? value(initial) : "not set"], "setup", depth, contexts);
        }return;
      }
      if (node.type === "ExpressionStatement") {
        const expression = unawait(node.expression);
        if (expression.type === "AssignmentExpression" && expression.left.type === "Identifier") {
          const name = expression.left.name;
          if (expression.operator === "=") { aliases.set(name, expression.right);if (!callAction(expression.right, depth, contexts, name)) add("Set value", [name, value(expression.right)], "setup", depth, contexts); }
          else { aliases.delete(name);add("Update value", [name], "setup", depth, contexts, undefined, "The calculation is retained in Source."); }
          return;
        }
        if (expression.type === "AssignmentExpression" && expression.left.type === "MemberExpression" && identifier(expression.left.object) === "params") {
          const name = expression.left.computed ? expression.left.property.value : expression.left.property.name;
          if (typeof name === "string") { delete parameterValues[parameterKey(name)];runtimeParameters.add(parameterKey(name));add("Set parameter", [name.replace(/^@/, ""), value(expression.right)], "setup", depth, contexts);return; }
        }
        if (expression.type === "UpdateExpression" && expression.argument.type === "Identifier") { aliases.delete(expression.argument.name);add("Update value", [expression.argument.name], "setup", depth, contexts);return; }
        if (expression.type === "CallExpression") {
          const method = methodName(expression.callee), root = identifier(expression.callee.object);
          const wrapper = testNames.has(identifier(expression.callee)) || namespaces.has(root) && method === "test";
          const step = method === "step" && (testNames.has(root) || root === "web");
          const callback = expression.arguments.find((argument: Ast) => ["ArrowFunctionExpression", "FunctionExpression"].includes(argument.type));
          if (["ArrowFunctionExpression", "FunctionExpression"].includes(expression.callee.type)) { visit(expression.callee.body, depth, contexts);return; }
          if ((wrapper || step) && callback) { if (step) add("Step", [value(expression.arguments[0])], "control", depth, contexts);visit(callback.body, step ? depth + 1 : depth, step ? [...contexts, `Step ${value(expression.arguments[0])}`] : contexts);return; }
          if (callAction(expression, depth, contexts)) return;
          add("Run custom instruction", [identifier(expression.callee) || method || "configured operation"], "custom", depth, contexts, undefined, "Custom code is retained. Review Source for its complete behavior.");return;
        }
      }
      if (node.type === "EmptyStatement") return;
      if (node.type === "ReturnStatement") { if (node.argument && callAction(node.argument, depth, contexts)) return;add("Return result", [value(node.argument)], "control", depth, contexts);return; }
      if (node.type === "ThrowStatement") { add("Stop with error", [value(node.argument)], "control", depth, contexts);return; }
      add("Run custom JavaScript", [], "custom", depth, contexts, undefined, "Custom code is retained. Review Source for its complete behavior.");
    };
    visit(tree);
    return rows;
  } catch {
    return [{ label: "Review incomplete instructions", args: [], kind: "custom", depth: 0, text: "Review incomplete instructions in Source", detail: "This draft cannot be interpreted safely yet. Its complete source is preserved." }];
  }
}

export function readableAutomationInstructionText(instruction: ReadableAutomationInstruction) {
  const scope = instruction.contexts?.length && instruction.kind !== "control" ? `${instruction.contexts.join(" / ")}: ` : "";
  return `${scope}${instruction.text}${instruction.kind === "custom" ? " (review Source for complete behavior)" : ""}`;
}

export function readableApiInstructions(request: StepApiRequest): ReadableAutomationInstruction[] {
  const row = (label: string, args: string[], kind: ReadableAutomationInstruction["kind"], detail?:string): ReadableAutomationInstruction => ({ label, args, kind, depth: 0, text: [label, ...args].join(" "), ...(detail ? {detail} : {}) });
  const labels: Record<string, string> = { status: "Verify status", header: "Verify response header", header_present: "Verify response header exists", body_contains: "Verify response body contains", body_not_contains: "Verify response body excludes", json_path: "Verify JSON path", json_schema: "Verify JSON schema", response_time: "Verify response time" };
  const operators: Record<string, string> = { eq: "equals", ne: "does not equal", contains: "contains", matches: "matches", exists: "exists", lt: "less than", lte: "at most", gt: "greater than", gte: "at least" };
  const requestDetails = [
    request.query_params?.length ? request.query_params.length+" query parameters" : "",
    request.body_mode && request.body_mode!=="none" ? request.body_mode.toUpperCase()+" request body" : "",
    request.auth?.type && request.auth.type!=="none" ? "Configured "+request.auth.type.replace(/_/g," ")+" authentication" : "",
  ].filter(Boolean).join(" · ");
  return [
    row("Send request", [request.method || "GET", request.url || "URL not configured"], "action", requestDetails),
    ...(request.validations || []).map(validation => {
      const label=labels[validation.kind] || "Verify response";
      if (validation.kind==="json_schema") return row(label,["Matches the documented response schema"],"assertion");
      if (validation.kind==="header_present") return row(label,[validation.target || "Header not configured"],"assertion");
      const operator = validation.kind==="response_time" ? operators[validation.operator && validation.operator!=="eq" ? validation.operator : "lte"]
        : validation.kind==="json_path" || validation.kind==="header" ? operators[validation.operator || "eq"] : "";
      const expected = validation.kind==="response_time" && /^\d+(?:\.\d+)?$/.test(validation.expected || "") ? validation.expected+" ms" : validation.expected;
      return row(label,[validation.target || "",operator,expected || ""].filter(Boolean),"assertion");
    }),
    ...(request.captures || []).map(capture => row("Capture response", [capture.path || "response path not configured", `as ${capture.parameter || "parameter not configured"}`], "action")),
  ];
}
