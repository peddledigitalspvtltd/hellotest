import { parse } from "acorn";

type RoutePattern = { fragments: string[]; anchored_start: boolean; anchored_end: boolean };
type Arguments = { playwright_source: string; playwright_locator?: string; assertion?: string; url?: string; url_parameter?: string; url_pattern?: RoutePattern; state?: string; timeout_ms?: number };
export type NativePlaywrightOperation = { name: string; arguments: Arguments };
type NativePlaywrightPlan = { operations: NativePlaywrightOperation[]; parameterKeys: string[]; publicParameterKeys: string[]; fixtureTextParameterKeys: string[] };
type Locator = { source: string; kind: "page" | "frame" | "locator"; keys: string[]; depth: number; exactTextParameter?: string };
type Value = { source: string; keys: string[]; literal?: string; key?: string };

const actions: Record<string, [string, number]> = {
  click: ["browser_click", 0], fill: ["browser_fill", 1], press: ["browser_press_key", 1], selectOption: ["browser_select_option", 1],
  check: ["browser_check", 0], uncheck: ["browser_uncheck", 0], hover: ["browser_hover", 0]
};
const conditions: Record<string, string> = {
  toBeVisible: "visible", toBeHidden: "hidden", toBeEnabled: "enabled", toBeDisabled: "disabled", toBeChecked: "checked",
  toBeEditable: "editable", toBeFocused: "focused", toBeAttached: "attached"
};
const valueChecks: Record<string, string> = { toHaveText: "text_content", toContainText: "text_content_contains", toHaveValue: "value" };
const textLocators = new Set(["getByText", "getByLabel", "getByPlaceholder", "getByTitle", "getByAltText", "getByTestId"]);
const roleStates = new Set(["checked", "disabled", "expanded", "includeHidden", "pressed", "selected"]);
const pageNames = new Set(["page", "playwrightPage"]);
const scopedKey = /^[tsr]\.[^\s@\u0000-\u001f][^\u0000-\u001f\u007f]{0,253}$/;
const legacyReference = /(?<![A-Za-z0-9_])@(?:(?:[tsr])\.)?(?:[A-Za-z][A-Za-z0-9_-]*|\[(?:\\.|[^\]\\\r\n])+\])/i;
const propertyName = (node: any) => node?.type === "MemberExpression" && !node.computed && !node.optional && node.property.type === "Identifier" ? node.property.name : null;
const call = (node: any) => node?.type === "CallExpression" && !node.optional;
const literal = (node: any) => node?.type === "Literal" && typeof node.value === "string" && node.value.length <= 2_000 ? node.value as string : null;
const pageNode = (node: any) => node?.type === "Identifier" && pageNames.has(node.name);
const options = (node: any) => {
  const properties = new Map<string, any>();
  if (!node) return properties;
  if (node.type !== "ObjectExpression") return null;
  for (const property of node.properties) {
    const key = property.key?.type === "Identifier" ? property.key.name : literal(property.key);
    if (property.type !== "Property" || property.kind !== "init" || property.computed || property.method || property.shorthand
      || !key || properties.has(key)) return null;
    properties.set(key, property.value);
  }
  return properties;
};
const printedOptions = (args: string[]) => `{ ${args.join(", ")} }`;
const literalMatcher = /^\^?(?:[^$^.*+?()[\]{}|\\\r\n\u2028\u2029]|\\[$^.*+?()[\]{}|\\/])+\$?$/;

/** A URL predicate supports literal fragments, optional anchors, and at most
 * three non-consecutive wildcards. It never executes a supplied RegExp. */
function routePattern(node: any): RoutePattern | null {
  const { pattern, flags } = node?.regex || {};
  if (!pattern || pattern.length > 160 || flags !== "") return null;
  let anchorEnd = false;
  const anchorStart = pattern.startsWith("^"), fragments = [""];
  for (let index = Number(anchorStart); index < pattern.length; index++) {
    const char = pattern[index];
    if (char === "$" && index === pattern.length - 1) { anchorEnd = true; break; }
    if (char === "." && pattern[index + 1] === "*") {
      if (fragments.length === 4 || fragments.length > 1 && !fragments.at(-1)) return null;
      fragments.push(""); index++; continue;
    }
    if (char === "\\") {
      const escaped = pattern[++index];
      if (!escaped || !"^$\\.*+?()[]{}|/-".includes(escaped)) return null;
      fragments[fragments.length - 1] += escaped;
    } else {
      if ("^$.*+?()[]{}|".includes(char) || /[\r\n\u2028\u2029]/.test(char)) return null;
      fragments[fragments.length - 1] += char;
    }
  }
  const filtered = fragments.filter(Boolean);
  return filtered.length ? { fragments: filtered, anchored_start: anchorStart && Boolean(fragments[0]), anchored_end: anchorEnd && Boolean(fragments.at(-1)) } : null;
}

export function matchesNativePlaywrightRoute(pattern: RoutePattern, href: string): boolean {
  const { fragments, anchored_start, anchored_end } = pattern;
  if (fragments.length === 1 && anchored_start && anchored_end) return href === fragments[0];
  const end = anchored_end ? fragments.at(-1)! : "";
  const boundary = href.length - end.length;
  if (anchored_end && !href.endsWith(end)) return false;
  let next = 0;
  for (let index = 0; index < fragments.length - Number(anchored_end); index++) {
    const fragment = fragments[index];
    const found = href.indexOf(fragment, next);
    if (found < 0 || (index === 0 && anchored_start && found !== 0) || found + fragment.length > boundary) return false;
    next = found + fragment.length;
  }
  return true;
}

/** This is a finite compiler for ordinary linear Playwright syntax. Only its
 * emitted commands execute. Whole sections fail atomically on unsupported AST
 * shapes; functions, imported code and supplied JavaScript never run. */
export function compileNativePlaywrightPlan(source: unknown): NativePlaywrightPlan | null {
  if (typeof source !== "string" || !source.trim() || source.length > 64_000) return null;
  const expressionBindings = /^(?:\s|\/\/[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/)*\/\/ @hellotest-parameter-bindings expressions-v1\s*(?:\r?\n|$)/.test(source);
  const aliases = new Map<string, Locator>(), operations: NativePlaywrightOperation[] = [];
  const parameterKeys = new Set<string>(), publicParameterKeys = new Set<string>(), fixtureTextParameterKeys = new Set<string>();
  const added = (keys: string[], target = parameterKeys) => keys.forEach(key => target.add(key));

  const stringValue = (node: any, composite = false, depth = 0): Value | null => {
    if (depth >= 5) return null;
    const text = literal(node);
    if (text !== null) return expressionBindings || !legacyReference.test(text) ? { source: JSON.stringify(text), keys: [], literal: text } : null;
    if (node?.type === "MemberExpression" && node.computed && !node.optional && node.object?.type === "Identifier" && node.object.name === "params") {
      const key = literal(node.property);
      if (key && scopedKey.test(key) && key === key.trim().toLowerCase() && !/^[tsr]\.\[.*\]$/.test(key))
        return { source: `params[${JSON.stringify(key)}]`, keys: [key], key };
    }
    if (composite && node?.type === "BinaryExpression" && node.operator === "+") {
      const left = stringValue(node.left, true, depth + 1), right = stringValue(node.right, true, depth + 1);
      if (left && right) return { source: `(${left.source} + ${right.source})`, keys: [...left.keys, ...right.keys] };
    }
    return null;
  };

  // A matched accessible name can contain one variable-length digit run
  // between literals when anchored to its start. Other matchers stay literal.
  const matchValue = (node: any, roleName = false): Value | null => {
    if (!node?.regex) return stringValue(node, true);
    const { pattern, flags } = node.regex;
    if (!pattern || pattern.length > 160 || !["", "i", "u", "iu", "ui"].includes(flags)) return null;
    if (!literalMatcher.test(pattern)) {
      const digits = pattern.split("\\d+");
      if (!roleName || digits.length !== 2 || !digits[0].startsWith("^") || digits[0].endsWith("$") || digits[1].startsWith("^")
        || !digits.every((part: string) => literalMatcher.test(part))) return null;
    }
    return { source: `new RegExp(${JSON.stringify(pattern)}, ${JSON.stringify(flags)})`, keys: [] };
  };

  const locator = (node: any, depth = 0): Locator | null => {
    if (depth >= 8) return null;
    if (pageNode(node)) return { source: "page", kind: "page", keys: [], depth: 0 };
    if (node?.type === "Identifier") return aliases.get(node.name) || null;
    if (!call(node)) return null;
    const method = propertyName(node.callee);
    const owner = locator(node.callee.object, depth + 1);
    if (!method || !owner || owner.depth >= 8) return null;
    const append = (args: string[], keys: string[] = [], kind: Locator["kind"] = "locator"): Locator => ({
      source: `${owner.source}.${method}(${args.join(", ")})`, kind, keys: [...owner.keys, ...keys], depth: owner.depth + 1
    });
    const filters = (node: any, allowVisible = false, exactTextParameter?: string) => {
      const fields = options(node), args = [], keys: string[] = [];
      if (!fields) return null;
      for (const [field, value] of fields) {
        if (allowVisible && field === "visible" && typeof value.value === "boolean" && value.type === "Literal") args.push(`visible: ${value.value}`);
        else if (["has", "hasNot"].includes(field)) {
          const nested = locator(value, depth + 1);
          if (nested?.kind !== "locator" || nested.depth >= 8) return null;
          args.push(`${field}: ${nested.source}`); keys.push(...nested.keys);
        } else if (["hasText", "hasNotText"].includes(field)) {
          const text = matchValue(value);
          // A parameter may narrow the same exact text lookup. It cannot
          // introduce a fuzzy search, a different value, or a negated match.
          if (!text || text.keys.length && (field !== "hasText" || !text.key || text.key !== exactTextParameter)) return null;
          args.push(`${field}: ${text.source}`); keys.push(...text.keys);
        } else return null;
      }
      return { args, keys };
    };
    if (method === "locator" || method === "frameLocator") {
      const selector = literal(node.arguments[0]);
      if (node.arguments.length < 1 || node.arguments.length > (method === "locator" ? 2 : 1) || !selector?.trim() || legacyReference.test(selector)
        || /^(?:page\.)?(?:getBy\w+|locator|frameLocator)\s*\(/.test(selector.trim())
        || /^(?:role|label|text|testid|placeholder|title|alt)=/.test(selector.trim())) return null;
      if (node.arguments.length === 1) return append([JSON.stringify(selector)], [], method === "frameLocator" ? "frame" : "locator");
      const matching = filters(node.arguments[1]);
      return matching ? append([JSON.stringify(selector), printedOptions(matching.args)], matching.keys) : null;
    }
    if (method === "contentFrame" && owner.kind === "locator" && !node.arguments.length) return append([], [], "frame");
    if (method === "filter" && owner.kind === "locator" && node.arguments.length === 1) {
      const matching = filters(node.arguments[0], true, owner.exactTextParameter);
      return matching?.args.length ? { ...append([printedOptions(matching.args)], matching.keys), exactTextParameter: owner.exactTextParameter } : null;
    }
    if (owner.kind === "locator" && ["first", "last", "nth"].includes(method)) {
      if (owner.keys.length) return null;
      const [index] = node.arguments;
      if (method !== "nth") return node.arguments.length ? null : append([]);
      return node.arguments.length === 1 && index?.type === "Literal" && Number.isSafeInteger(index.value) && index.value >= 0 && index.value <= 2_000
        ? append([String(index.value)]) : null;
    }
    if ((method !== "getByRole" && !textLocators.has(method)) || node.arguments.length < 1 || node.arguments.length > 2) return null;
    const identity = method === "getByRole" ? stringValue(node.arguments[0]) : matchValue(node.arguments[0]);
    const fields = options(node.arguments[1]);
    if (!identity || !fields || method === "getByRole" && !/^[a-z][a-z0-9-]{0,63}$/.test(identity.literal || "")
      || method === "getByTestId" && node.arguments.length !== 1) return null;
    const args = [], keys = [...identity.keys];
    for (const [field, value] of fields) {
      if ((field === "exact" || method === "getByRole" && roleStates.has(field)) && value.type === "Literal" && typeof value.value === "boolean")
        args.push(`${field}: ${value.value}`);
      else if (method === "getByRole" && field === "level" && value.type === "Literal" && Number.isSafeInteger(value.value) && value.value >= 1 && value.value <= 20)
        args.push(`level: ${value.value}`);
      else if (method === "getByRole" && field === "name") {
        const label = matchValue(value, true);
        if (!label) return null;
        args.push(`name: ${label.source}`); keys.push(...label.keys);
      } else return null;
    }
    if (keys.length && (method === "getByRole" || textLocators.has(method)) && fields.get("exact")?.value !== true) return null;
    const target = append([identity.source, ...(node.arguments.length === 2 ? [printedOptions(args)] : [])], keys);
    return method === "getByText" && identity.key ? { ...target, exactTextParameter: identity.key } : target;
  };

  const timeoutOption = (node: any) => node?.type === "Literal" && Number.isSafeInteger(node.value) && node.value > 0 && node.value <= 60_000;
  const locatorWait = (node: any): NativePlaywrightOperation | null => {
    const target = locator(node.callee.object), fields = options(node.arguments[0]);
    if (target?.kind !== "locator" || !fields || node.arguments.length > 1) return null;
    let state = "visible", timeout: number | undefined;
    const settings = [];
    for (const [field, value] of fields) {
      if (field === "state" && ["attached", "detached", "visible", "hidden"].includes(literal(value) || "")) {
        state = value.value; settings.push(`state: ${JSON.stringify(state)}`);
      } else if (field === "timeout" && timeoutOption(value)) {
        timeout = value.value; settings.push(`timeout: ${timeout}`);
      } else return null;
    }
    added(target.keys, fixtureTextParameterKeys);
    return { name: "browser_wait_for_locator", arguments: { state, ...(timeout === undefined ? {} : { timeout_ms: timeout }),
      playwright_source: `await ${target.source}.waitFor(${node.arguments.length ? printedOptions(settings) : ""});` } };
  };
  const navigation = (node: any, method: string): NativePlaywrightOperation | null => {
    if (node.arguments.length < 1 || node.arguments.length > 2) return null;
    const pattern = method === "waitForURL" ? routePattern(node.arguments[0]) : null;
    const target = stringValue(node.arguments[0]), fields = options(node.arguments[1]);
    if (!fields || !pattern && (!target || !target.key && target.literal === undefined)) return null;
    if (target?.literal !== undefined) {
      const parsed = new URL(target.literal);
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || target.literal.includes("*")
        || method === "waitForURL" && /[{}]/.test(target.literal)) return null;
    }
    const settings = [];
    let timeout: number | undefined;
    for (const [field, value] of fields) {
      if (field === "waitUntil" && ["commit", "load", "domcontentloaded"].includes(literal(value) || "")) settings.push(`waitUntil: ${JSON.stringify(value.value)}`);
      else if (field === "timeout" && timeoutOption(value)) {
        timeout = value.value; settings.push(`timeout: ${timeout}`);
      }
      else return null;
    }
    added(target?.keys || [], publicParameterKeys);
    return { name: method === "goto" ? "browser_navigate" : "browser_wait_for_url", arguments: {
      playwright_source: `await page.${method}(${pattern ? "reviewedRoute" : target!.source}${node.arguments.length === 2 ? `, ${printedOptions(settings)}` : ""});`,
      ...(timeout === undefined ? {} : { timeout_ms: timeout }),
      ...(pattern ? { url_pattern: pattern } : target?.key ? { url_parameter: target.key } : { url: target!.literal })
    } };
  };

  const assertion = (node: any, method: string): NativePlaywrightOperation | null => {
    let expectation = node.callee.object, negated = false;
    if (propertyName(expectation) === "not") { negated = true; expectation = expectation.object; }
    if (!call(expectation) || expectation.callee?.type !== "Identifier" || expectation.callee.name !== "expect" || expectation.arguments.length !== 1) return null;
    const target = locator(expectation.arguments[0]);
    if (!target || target.kind === "frame") return null;
    const page = target.kind === "page", pageCheck = ["toHaveURL", "toHaveTitle"].includes(method);
    const condition = Object.hasOwn(conditions, method) ? conditions[method] : null;
    const valueCheck = Object.hasOwn(valueChecks, method) ? valueChecks[method] : null;
    const attributeCheck = method === "toHaveAttribute";
    if (page !== pageCheck || !condition && !valueCheck && !pageCheck && !attributeCheck && method !== "toHaveCount") return null;
    const hasValue = !condition;
    const required = attributeCheck ? 2 : Number(hasValue);
    if (node.arguments.length < required || node.arguments.length > required + 1) return null;
    const attribute = attributeCheck ? literal(node.arguments[0]) : null;
    if (attributeCheck && !/^[a-zA-Z_][\w:.-]{0,79}$/.test(attribute || "")) return null;
    const expected = node.arguments[Number(attributeCheck)];
    let value: Value | null = null;
    if (hasValue) {
      value = method === "toHaveCount" && expected?.type === "Literal" && Number.isSafeInteger(expected.value) && expected.value >= 0 && expected.value <= 2_000
        ? { source: String(expected.value), keys: [] } : method === "toHaveCount" ? null : matchValue(expected);
      if (!value) return null;
    }
    const matcherOptions = options(node.arguments[required]), rendered = [];
    if (!matcherOptions) return null;
    for (const [field, property] of matcherOptions) {
      if (field === "timeout" && timeoutOption(property)) rendered.push(`timeout: ${property.value}`);
      else if (field === "useInnerText" && ["toHaveText", "toContainText"].includes(method) && property.type === "Literal" && typeof property.value === "boolean") rendered.push(`useInnerText: ${property.value}`);
      else return null;
    }
    added(target.keys, fixtureTextParameterKeys);
    added(value?.keys || []);
    const args = [...(attribute ? [JSON.stringify(attribute)] : []), ...(value ? [value.source] : []), ...(node.arguments.length > required ? [printedOptions(rendered)] : [])];
    return { name: "browser_assert", arguments: { assertion: condition || valueCheck || (attributeCheck ? "attribute" : method === "toHaveCount" ? "count" : method === "toHaveURL" ? "url" : "title"),
      playwright_source: `await expect(${target.source})${negated ? ".not" : ""}.${method}(${args.join(", ")});` } };
  };

  try {
    const program = parse(source, { ecmaVersion: "latest", sourceType: "module", allowAwaitOutsideFunction: true });
    for (const statement of program.body) {
      if (statement.type === "EmptyStatement") continue;
      if (statement.type === "VariableDeclaration" && statement.kind === "const") {
        for (const declaration of statement.declarations) {
          if (declaration.id.type !== "Identifier" || pageNames.has(declaration.id.name) || ["expect", "params"].includes(declaration.id.name)
            || aliases.has(declaration.id.name) || aliases.size >= 32) return null;
          const target = locator(declaration.init);
          if (!target || target.kind === "page" || target.source.length > 4_000) return null;
          aliases.set(declaration.id.name, target);
        }
        continue;
      }
      if (statement.type !== "ExpressionStatement" || statement.expression.type !== "AwaitExpression") return null;
      const node: any = statement.expression.argument;
      if (!call(node)) return null;
      const method = propertyName(node.callee);
      if (!method) return null;
      let operation: NativePlaywrightOperation | null;
      if (pageNode(node.callee.object) && ["goto", "waitForURL"].includes(method)) operation = navigation(node, method);
      else if (method === "waitFor") operation = locatorWait(node);
      else if (Object.hasOwn(actions, method)) {
        const [name, count] = actions[method], target = locator(node.callee.object);
        if (target?.kind !== "locator" || node.arguments.length !== count) return null;
        const value = count ? stringValue(node.arguments[0]) : null;
        if (count && !value) return null;
        added(target.keys, publicParameterKeys); added(value?.keys || []);
        operation = { name, arguments: { playwright_source: `await ${target.source}.${method}(${value?.source || ""});`, playwright_locator: target.source } };
      } else operation = assertion(node, method);
      if (!operation || operation.arguments.playwright_source.length > 8_000 || operations.length >= 40) return null;
      operations.push(operation);
    }
  } catch { return null; }
  return operations.length ? { operations, parameterKeys: [...parameterKeys].sort(), publicParameterKeys: [...publicParameterKeys].sort(),
    fixtureTextParameterKeys: [...fixtureTextParameterKeys].sort() } : null;
}
