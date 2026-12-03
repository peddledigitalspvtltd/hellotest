import { resolveRepositoryLocator, type RepositoryLocatorRoot } from "./repositoryLocator.js";
import { portableCodegenLocator } from "./recorderCodegenLocator.js";

type Candidate = { locator: string; confidenceScore: number; matchCount: number; warning: string | null; recommended: boolean };
type CaptureSelection = { kind: "inspection" | "recording"; token: string };

/** `null` means the selected node is no longer available. Zero means it is
 * available, but the actual Playwright locator does not contain it. */
export async function countCapturedLocatorMatches(page: RepositoryLocatorRoot, expression: string, selection: CaptureSelection, publicIdentities?: string[]): Promise<number | null> {
  return resolveRepositoryLocator(page, expression).evaluateAll((elements, selected) => {
    const capture = window as typeof window & {
      __hellotestInspectTargets?: Map<string, Element>;
      __hellotestRecorderActionTarget?: (token: string) => Element | undefined;
    };
    const target = selected.selection.kind === "inspection" ? capture.__hellotestInspectTargets?.get(selected.selection.token)
      : capture.__hellotestRecorderActionTarget?.(selected.selection.token);
    if (!target?.isConnected) return null;
    if (selected.publicIdentities) {
      const restricted = "[data-private],[data-sensitive],[contenteditable]:not([contenteditable=false])";
      for (let node: Element | null = target; node;) {
        if (node.matches(restricted)) return 0;
        const root = node.getRootNode();
        node = node.assignedSlot || node.parentElement || (root instanceof ShadowRoot ? root.host : null);
      }
      if (target instanceof HTMLInputElement && (target.type === "password" || /\b(?:current-password|new-password|one-time-code)\b/i.test(target.autocomplete))) return 0;
      if (target instanceof HTMLInputElement && !["button", "submit", "reset", "image"].includes(target.type)
        || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
        const value = target.value.trim().toLowerCase();
        if (value && selected.publicIdentities.some(identity => {
          const normalized = identity.trim().toLowerCase();
          return normalized === value || value.length >= 4 && normalized.includes(value);
        })) return 0;
      }
    }
    return elements.includes(target as HTMLElement) ? elements.length : 0;
  }, { selection, publicIdentities });
}

/** The public normalizer uses Playwright's Codegen locator generator. Seed it
 * from a verified capture and verify the translated replay locator as well. */
export async function normalizeCapturedCodegenLocator(page: RepositoryLocatorRoot, seed: string, selection: CaptureSelection) {
  try {
    const locator = resolveRepositoryLocator(page, seed);
    if (typeof locator.normalize !== "function") return null;
    if (await countCapturedLocatorMatches(page, seed, selection, []) !== 1) return null;
    const normalized = portableCodegenLocator((await locator.normalize()).toString().trim());
    if (!normalized || await countCapturedLocatorMatches(page, normalized.locator, selection, normalized.identities) !== 1) return null;
    return { locator: normalized.locator, strength: normalized.strength };
  } catch { return null; }
}

/** Capture-time DOM guesses cannot establish Playwright matching semantics.
 * Recheck every candidate and keep only selectors containing the clicked node. */
export async function validateInspectionLocatorCandidates<T extends Candidate>(page: RepositoryLocatorRoot, candidates: T[], selectionToken?: string): Promise<T[]> {
  const checked = await Promise.all(candidates.map(async (candidate): Promise<T | null> => {
    try {
      const matchCount = selectionToken ? await countCapturedLocatorMatches(page, candidate.locator, { kind: "inspection", token: selectionToken })
        : await resolveRepositoryLocator(page, candidate.locator).count();
      if (matchCount === null || selectionToken && matchCount === 0) return null;
      const warning = matchCount !== 1 ? `Matches ${matchCount} elements on this screen.`
        : /^Matches \d+ elements/.test(candidate.warning || "") ? null : candidate.warning;
      const confidenceScore = candidate.matchCount === 1 && matchCount !== 1 ? Math.max(0.25, candidate.confidenceScore - 0.24) : candidate.confidenceScore;
      return { ...candidate, matchCount, confidenceScore, warning, recommended: matchCount === 1 && confidenceScore >= 0.9 && !warning };
    } catch { return null; }
  }));
  const valid: T[] = [];
  for (const candidate of checked) if (candidate !== null) valid.push(candidate as T);
  return valid.sort((left, right) => Number(right.matchCount === 1) - Number(left.matchCount === 1) || right.confidenceScore - left.confidenceScore);
}
