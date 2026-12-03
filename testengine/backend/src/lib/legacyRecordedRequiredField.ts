import { parse, parseExpressionAt, type Expression } from "acorn";
import type { Page } from "playwright";

function exactTextboxName(call: Expression): string | undefined {
  if (call.type !== "CallExpression" || call.arguments.length !== 2) return;
  const method = call.callee;
  const isGetByRole = method.type === "Identifier" && method.name === "getByRole"
    || method.type === "MemberExpression" && !method.computed && method.object.type === "Identifier" && method.object.name === "page"
      && method.property.type === "Identifier" && method.property.name === "getByRole";
  if (!isGetByRole) return;
  const [role, options] = call.arguments;
  if (role.type !== "Literal" || role.value !== "textbox" || options.type !== "ObjectExpression" || options.properties.length !== 2) return;
  const literalProperty = (key: string) => options.properties.find(property => property.type === "Property" && !property.computed
    && (property.key.type === "Identifier" ? property.key.name : property.key.type === "Literal" && property.key.value) === key);
  const name = literalProperty("name"), exact = literalProperty("exact");
  if (name?.type === "Property" && name.value.type === "Literal" && typeof name.value.value === "string"
    && /\s+\*$/.test(name.value.value) && exact?.type === "Property" && exact.value.type === "Literal" && exact.value.value === true) return name.value.value;
}

function recordedName(source: string, resolveRepository: (value: string) => string): { value: string; start: number; end: number } | undefined {
  const keyword = /^\/\/ Keyword: web\.(click|fill)\(/.exec(source);
  if (!keyword) return;
  const { body } = parse(source, { ecmaVersion: "latest", sourceType: "module", allowAwaitOutsideFunction: true });
  const block = body[0];
  if (body.length !== 1 || block.type !== "BlockStatement" || block.body.length !== 2) return;
  const [declaration, statement] = block.body;
  if (declaration.type !== "VariableDeclaration" || declaration.kind !== "const" || declaration.declarations.length !== 1
    || statement.type !== "ExpressionStatement" || statement.expression.type !== "AwaitExpression") return;
  const { id, init } = declaration.declarations[0];
  const action = statement.expression.argument;
  if (id.type !== "Identifier" || action.type !== "CallExpression" || action.callee.type !== "MemberExpression"
    || action.callee.computed || action.callee.object.type !== "Identifier" || action.callee.object.name !== id.name
    || action.callee.property.type !== "Identifier" || action.callee.property.name !== keyword[1]) return;
  if (init?.type !== "CallExpression" || init.callee.type !== "MemberExpression" || init.callee.computed
    || init.callee.object.type !== "Identifier" || init.callee.object.name !== "page" || init.callee.property.type !== "Identifier") return;
  let name = exactTextboxName(init);
  const reference = init.arguments[0];
  if (!name && init.callee.property.name === "locator" && init.arguments.length === 1 && reference?.type === "Literal" && typeof reference.value === "string") {
    const resolved = resolveRepository(reference.value).trim();
    if (resolved === reference.value) return;
    const locator = parseExpressionAt(resolved, 0, { ecmaVersion: "latest" });
    if (resolved.slice(locator.end).trim()) return;
    name = exactTextboxName(locator);
  }
  if (name) return { value: name, start: init.start, end: init.end };
}

/**
 * Early recorder releases included the visible required marker in exact names.
 * Change only an in-memory single recorded field action and only when the
 * original label, hidden marker and one native replacement are observed.
 */
export async function recoverLegacyRecordedRequiredField(page: Page, source: string, {
  resolveRepository = value => value,
  actionTimeoutMs = 5_000
}: { resolveRepository?: (value: string) => string; actionTimeoutMs?: number } = {}): Promise<string> {
  let attachmentTimedOut = false;
  try {
    const recorded = recordedName(source, resolveRepository);
    if (!recorded || page.isClosed()) return source;
    const name = recorded.value.replace(/\s+\*$/, "").trim();
    if (!name) return source;
    const original = page.getByRole("textbox", { name: recorded.value, exact: true });
    if (await original.count() !== 0) return source;
    const candidate = page.getByRole("textbox", { name, exact: true });
    await original.or(candidate).first().waitFor({ state: "attached", timeout: actionTimeoutMs }).catch(error => {
      attachmentTimedOut = error instanceof Error && error.name === "TimeoutError";
      throw error;
    });
    const [originalCount, candidateCount] = await Promise.all([original.count(), candidate.count()]);
    if (originalCount !== 0 || candidateCount !== 1) return source;
    const hasRequiredMarker = await candidate.evaluate((element, expected) => {
      if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)
        || !element.required && element.getAttribute("aria-required") !== "true") return false;
      const labels = [...(element.labels || []), ...(element.getAttribute("aria-labelledby") || "").split(/\s+/)
        .filter(Boolean).map(id => element.ownerDocument.getElementById(id))];
      const normalize = (text: string | null) => (text || "").replace(/\s+/g, " ").trim();
      return labels.some(label => label && normalize(label.textContent) === normalize(expected)
        && Array.from(label.querySelectorAll('[aria-hidden="true"]')).some(marker => normalize(marker.textContent) === "*"));
    }, recorded.value, { timeout: 600 });
    return hasRequiredMarker
      ? source.slice(0, recorded.start) + `page.getByRole("textbox", { name: ${JSON.stringify(name)}, exact: true })` + source.slice(recorded.end)
      : source;
  } catch (error) {
    // An exhausted attachment budget already gives a truthful step failure.
    if (attachmentTimedOut) throw error;
    // Other read/DOM failures leave the original exact matcher in charge.
    return source;
  }
}
