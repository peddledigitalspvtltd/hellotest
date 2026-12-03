import type { Locator } from "playwright";

/** Resolve before interacting. Keep every present selector in the resulting
 * locator so a later re-render cannot silently change the agreed target. */
export async function resolveRecordedTarget(candidates: Locator[], timeoutMs: number, countMatches: (locator: Locator, timeout: number) => Promise<number>): Promise<Locator> {
  const deadline = performance.now() + timeoutMs;
  let message = "Recorded locator candidates could not be verified within the action timeout.";
  let observedConflict = false;

  while (performance.now() < deadline) {
    const present: Array<{ locator: Locator; count: number }> = [];
    // Sequential probes share each pinned frame owner's initial admission.
    for (const locator of candidates) {
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0) break;
      const count = await countMatches(locator, remaining);
      if (count) present.push({ locator, count });
    }
    if (performance.now() >= deadline) break;
    // One candidate disappearing does not resolve a known disagreement.
    // Wait for corroboration when the captured identities diverged.
    if (!observedConflict && present.length === 1 && present[0].count === 1) return present[0].locator;

    if (present.length > 1) {
      const intersection = present.slice(1).reduce((locator, next) => locator.and(next.locator), present[0].locator);
      const count = await countMatches(intersection, Math.max(1, Math.ceil(deadline - performance.now())));
      if (performance.now() >= deadline) break;
      if (count === 1) return intersection;
      if (!count) observedConflict = true;
    }
    if (observedConflict) message = "Recorded locator candidates matched different elements.";
    else if (present.length) message = "Recorded locator candidates matched more than one element.";
    else message = "No recorded locator candidate matched an element.";

    const remaining = deadline - performance.now();
    if (remaining > 0) await new Promise<void>(resolve => setTimeout(resolve, Math.min(75, remaining)));
  }

  throw new Error(`${message} Inspect the target and record this step again.`);
}
