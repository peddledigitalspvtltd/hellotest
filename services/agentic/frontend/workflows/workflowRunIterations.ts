export function recordedIterations(result?: Record<string, unknown>) {
  const iterations = result?.iterations;
  return Array.isArray(iterations)
    ? iterations.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item)))
    : [];
}

export function iterationReviewStatus(iteration: Record<string, unknown>) {
  if (iteration.status === "failed") return "failed";
  const output = iteration.output as { verification?: { status?: unknown } } | undefined;
  if (output?.verification?.status === "needs_input") return "needs_input";
  return undefined;
}

export function findReviewIteration(
  nodes: ReadonlyArray<{ id: string }>,
  results: ReadonlyMap<string, Record<string, unknown>>,
) {
  let needsInput: { nodeId: string; index: number } | undefined;
  for (const { id: nodeId } of nodes) {
    for (const [index, iteration] of recordedIterations(results.get(nodeId)).entries()) {
      const status = iterationReviewStatus(iteration);
      if (status === "failed") return { nodeId, index };
      if (status === "needs_input" && !needsInput) needsInput = { nodeId, index };
    }
  }
  return needsInput;
}
