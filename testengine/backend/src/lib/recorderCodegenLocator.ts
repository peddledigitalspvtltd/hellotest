import { parseExpressionAt } from "acorn";

type Node = {
  type: string;
  end: number;
  name?: string;
  value?: unknown;
  regex?: unknown;
  optional?: boolean;
  computed?: boolean;
  method?: boolean;
  shorthand?: boolean;
  kind?: string;
  callee?: Node;
  object?: Node;
  property?: Node;
  key?: Node;
  arguments?: Node[];
  properties?: Node[];
};

type CapturedCodegenCandidate = {
  locator: string;
  strength: "contract" | "semantic" | "text";
  identities: string[];
};

const call = (node?: Node) => node?.type === "CallExpression" && !node.optional && !node.callee?.optional
  && (node.callee?.type === "Identifier" || node.callee?.type === "MemberExpression" && !node.callee.computed)
  ? { method: node.callee.name ?? node.callee.property?.name, owner: node.callee.object, args: node.arguments || [] } : null;
const literal = (node?: Node) => node?.type === "Literal" && typeof node.value === "string" && !node.regex ? node.value : undefined;
const safeIdentity = (value?: string): value is string => Boolean(value?.trim() && value.length <= 120 && /\p{L}/u.test(value)
  && !/[@\u0000-\u001f\u007f]|:\/\/|\d{7,}/.test(value));

function isFrameOwner(node: Node): boolean {
  const head = call(node);
  if (!head) return false;
  if (head.method === "frameLocator") return head.args.length === 1 && literal(head.args[0]) !== undefined && (!head.owner || isFrameOwner(head.owner));
  if (head.method !== "contentFrame" || head.args.length) return false;
  const frame = call(head.owner);
  return Boolean(frame?.method === "locator" && frame.args.length === 1 && literal(frame.args[0]) !== undefined
    && (!frame.owner || isFrameOwner(frame.owner)));
}

/** Playwright supplies the generated locator, while HelloTest checks the
 * exactness and supported replay syntax. Existing verified frame owners
 * remain the only authority for frame traversal. */
export function portableCodegenLocator(source: string): CapturedCodegenCandidate | null {
  if (source.length > 1_000) return null;
  let parsed: Node;
  try { parsed = parseExpressionAt(source, 0, { ecmaVersion: "latest" }) as Node; }
  catch { return null; }
  if (parsed.end !== source.length) return null;
  const terminal = call(parsed);
  if (!terminal || !terminal.method || terminal.args.length < 1 || terminal.args.length > 2) return null;
  const [identity, settings] = terminal.args;
  const value = literal(identity);
  if (!safeIdentity(value)) return null;

  let scope = "";
  const identities = [value];
  if (terminal.owner && !isFrameOwner(terminal.owner)) {
    const parent = call(terminal.owner);
    const key = literal(parent?.args[0]);
    if (parent?.method !== "getByTestId" || parent.args.length !== 1 || !safeIdentity(key) || !/^[\w.:-]+$/.test(key)
      || parent.owner && !isFrameOwner(parent.owner) || !["getByRole", "getByLabel"].includes(terminal.method)) return null;
    scope = `locator(${JSON.stringify(`[data-testid="${key}"]`)}).`;
    identities.push(key);
  }

  const valueSource = JSON.stringify(value);
  if (terminal.method === "getByTestId" && !settings && !scope) return { locator: `getByTestId(${valueSource})`, strength: "contract", identities };

  let name: string | undefined;
  if (settings) {
    if (settings.type !== "ObjectExpression") return null;
    const seen = new Set<string>();
    for (const option of settings.properties || []) {
      const property = option.key?.name ?? (typeof option.key?.value === "string" ? option.key.value : undefined);
      if (option.type !== "Property" || option.kind !== "init" || option.method || option.shorthand || option.computed || !property || seen.has(property)) return null;
      seen.add(property);
      if (property === "name" && terminal.method === "getByRole") name = literal(option.value as Node);
      else if (property !== "exact" || (option.value as Node)?.type !== "Literal" || typeof (option.value as Node).value !== "boolean") return null;
    }
  }
  if (terminal.method === "getByRole" && /^[a-z][a-z0-9-]{0,63}$/.test(value) && safeIdentity(name)) {
    return { locator: `${scope}getByRole(${valueSource}, { name: ${JSON.stringify(name)}, exact: true })`, strength: "semantic", identities: [...identities, name] };
  }
  if (!["getByLabel", "getByPlaceholder", "getByText", "getByTitle", "getByAltText"].includes(terminal.method)) return null;
  return { locator: `${scope}${terminal.method}(${valueSource}, { exact: true })`, strength: terminal.method === "getByText" ? "text" : "semantic", identities };
}
