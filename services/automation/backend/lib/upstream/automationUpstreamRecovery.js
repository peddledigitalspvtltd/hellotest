const { createHash } = require('node:crypto');

const refPattern = /^(f\d+)?e\d+$/;
const descriptions = new Set(['element', 'startElement', 'endElement']);
const targets = new Set(['target', 'ref', 'startTarget', 'endTarget']);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function isTransientSnapshotFailure(result) {
  if (!result?.isError || result.content?.length !== 1 || result.content[0]?.type !== 'text') return false;
  const text = result.content[0].text;
  // Classify only the native error header. Accessible names and page excerpts
  // may contain arbitrary text and cannot change recovery behavior.
  const line = /^### Error\r?\n([^\r\n]*)/.exec(text)?.[1];
  return /^(?:(?:Error|TimeoutError):\s*)?(?:(?:page|locator)\.ariaSnapshot:\s*)?(?:Execution context was destroyed(?:, most likely because of a navigation)?|Frame was detached|Timeout \d+ms exceeded)\.?$/.test(line || '');
}

function canRetainAfterObservationTransportFailure(error) {
  return error?.action_outcome === 'not_attempted'
    && !error.outcome_unknown && !error.transactionOutcomeUnknown && error.name !== 'AbortError'
    && ![401, 403, 429, 499].includes(error.upstreamStatusCode ?? error.statusCode)
    && ['AUTOMATION_BROWSER_ENGINE_UNAVAILABLE', 'AUTOMATION_BROWSER_SESSION_EXPIRED', 'BROWSER_TRANSPORT_TIMEOUT'].includes(error.code);
}

function classifyUpstreamRecovery(error, {effectDispatched, outcomeUnknown}) {
  if (outcomeUnknown || error.action_outcome === 'unknown') return {action_outcome:'unknown',retry_safe:false,recovery_action:'inspect_application'};
  if (error.name === 'AbortError' || [401,403].includes(error.statusCode)
    || ['BATCH_LEASE_LOST','BATCH_JOB_LEASE_LOST'].includes(error.code)) {
    return {action_outcome:error.action_outcome || (effectDispatched?'completed':'not_attempted'),retry_safe:false};
  }
  if (effectDispatched) return {action_outcome:error.action_outcome || 'completed',retry_safe:false,recovery_action:'review_retained_evidence'};
  return {
    action_outcome:error.action_outcome || 'not_attempted',
    retry_safe:error.retry_safe !== false,
    ...(error.retry_safe !== false ? {recovery_action:'retry_build'} : {})
  };
}

function subjectIdentity(node) {
  const frame = refPattern.exec(node.ref)?.[1] || '';
  return JSON.stringify([frame, node.role, node.name, node.context.map(parent => [parent.role, parent.name])]);
}

function canonicalAction(value, identifyTarget, field = false) {
  if (Array.isArray(value)) return value.map(item => canonicalAction(item, identifyTarget, field));
  if (!value || typeof value !== 'object') return value;
  return Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).flatMap(([key, item]) => {
    if (descriptions.has(key) || field && key === 'name') return [];
    return [[key, targets.has(key) ? identifyTarget(item) : canonicalAction(item, identifyTarget, key === 'fields')]];
  });
}

/** Compare only subjects from the current native snapshot. Model descriptions
 * and new ref numbers do not turn a confirmed side effect into new work. */
function nativeActionKeys(name, args, page, snapshotTargets = []) {
  if (name === 'browser_click') args = { button: 'left', doubleClick: false, ...args,
    modifiers: Array.isArray(args.modifiers) ? [...new Set(args.modifiers)].sort() : args.modifiers || [] };
  if (name === 'browser_type') args = { submit: false, slowly: false, ...args };
  const exact = hash([page, name, canonicalAction(args, ref => ref)]);
  const byRef = new Map(), counts = new Map();
  for (const target of snapshotTargets) {
    if (!target.name) continue;
    const identity = subjectIdentity(target);
    counts.set(identity, (counts.get(identity) || 0) + 1);
    byRef.set(target.ref, identity);
  }
  let targetFound = false, allTargetsObserved = true;
  const bySubject = canonicalAction(args, ref => {
    targetFound = true;
    const identity = byRef.get(ref);
    if (!identity || counts.get(identity) !== 1) allTargetsObserved = false;
    return identity;
  });
  return { exact, subject: targetFound && allTargetsObserved ? hash([page, name, bySubject]) : null };
}

function createNativeActionLedger() {
  const exact = new Map(), subjects = new Map(), unbound = new Map();
  const count = (ledger, key) => ledger.get(key) || 0;
  const increment = (ledger, key) => ledger.set(key, count(ledger, key) + 1);
  return {
    count(keys) {
      return keys.subject ? count(subjects, keys.subject) + count(unbound, keys.exact) : count(exact, keys.exact);
    },
    record(keys) {
      increment(exact, keys.exact);
      if (keys.subject) increment(subjects, keys.subject);
      else increment(unbound, keys.exact);
    }
  };
}

function unresolvedNativeCheck(section, step, mutation, keysFor) {
  if (!String(step.expected_result || '').trim()) return null;
  const after = section.findLastIndex(item => mutation(item) && !item.result.isError);
  const checks = section.slice(after + 1).filter(item => keysFor(item));
  const pending = [];
  for (const check of checks) {
    const keys = keysFor(check);
    const previous = pending.findIndex(item => {
      const earlier = keysFor(item);
      return earlier.subject && keys.subject ? earlier.subject === keys.subject : earlier.exact === keys.exact;
    });
    if (previous !== -1) pending.splice(previous, 1);
    if (check.result.isError) pending.push(check);
  }
  if (checks.length) return pending.at(-1) || null;
  // A later mutation can invalidate old failures, but needs fresh proof to
  // establish an outcome that was already checked and found unsatisfied.
  const earlier = section.findLast(item => keysFor(item));
  return earlier?.result.isError ? earlier : null;
}

module.exports = { nativeActionKeys, createNativeActionLedger, unresolvedNativeCheck, isTransientSnapshotFailure,
  canRetainAfterObservationTransportFailure, classifyUpstreamRecovery };
