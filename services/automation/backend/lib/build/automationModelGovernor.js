'use strict';
/**
 * The layer around the decision model for one build: it counts what the model costs, keeps the context small, and turns a
 * failure that more context cannot fix into one cheaper attempt instead of a failed case.
 *
 *   meter     every provider response reports its tokens; they are summed per phase for the build.
 *   pressure  past a share of the token budget, prompts are compacted before they are sent. Past the budget the build stops
 *             with its saved sections intact, like any other allowance.
 *   recovery  a timeout, a context-size error or a truncated answer earns exactly one retry with a compacted prompt and a
 *             shorter wait. Quota, authentication and model errors are final; transport errors keep their own retry policy
 *             below this layer. Each recovery is reported so a reviewer can see why a call ran twice.
 *
 * Compaction only shortens evidence text and repeated lists. The section under work, host feedback, tool contracts and
 * private-binding tokens are never touched, and the packet says the context was shortened so the model fetches anything
 * missing instead of guessing.
 */

const DEFAULT_BUDGET = 1_200_000;
const PRESSURE_AT = 0.7;
const MIN_RETRY_WINDOW_MS = 15_000;
const SIZE_OR_TIME = new Set(['LLM_TIMEOUT', 'DEPENDENCY_TIMEOUT', 'LLM_CONTEXT_LIMIT', 'LLM_REQUEST_TOO_LARGE', 'LLM_RATE_LIMIT_REQUEST_TOO_LARGE',
  'AI_INPUT_BUDGET_EXCEEDED', 'AI_OUTPUT_TRUNCATED']);
const FINAL = new Set(['LLM_AUTHENTICATION_FAILED', 'LLM_QUOTA_EXCEEDED', 'LLM_MODEL_NOT_FOUND', 'AI_PROVIDER_REFUSAL', 'AI_CONFIGURATION_INVALID', 'AI_INSTRUCTION_MISSING',
  'AUTOMATION_BUILD_DEADLINE', 'AUTOMATION_TOKEN_BUDGET_EXHAUSTED', 'BATCH_LEASE_LOST', 'BATCH_JOB_LEASE_LOST']);

const count = value => Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.round(Number(value)) : 0;

/** 'final' | 'compact' | 'transport'. Only 'compact' errors are worth another, cheaper attempt. */
function classify(error) {
  if (!error || error.name === 'AbortError' || FINAL.has(error.code) || [401, 403].includes(error.statusCode)) return 'final';
  if (SIZE_OR_TIME.has(error.code) || SIZE_OR_TIME.has(error.provider_failure_code)) return 'compact';
  // The deadline code is raised both by a slow provider and by an exhausted build; the caller checks the time left.
  if (error.code === 'DEADLINE_EXCEEDED') return 'compact';
  return 'transport';
}

const LEVELS = [
  { text: 6000, observations: 2, completed: 4, flow: 7, ranked: 5 },
  { text: 2500, observations: 1, completed: 2, flow: 5, ranked: 3 }
];
const clip = (value, limit) => typeof value === 'string' && value.length > limit
  ? `${value.slice(0, Math.floor(limit * 0.7))}\n… [${value.length - limit} characters omitted] …\n${value.slice(-Math.floor(limit * 0.3))}` : value;

/** The prompt, shortened to a level. Non-JSON prompts are clipped as plain text. */
function compactPrompt(prompt, level = 1) {
  const rule = LEVELS[Math.min(Math.max(level, 1), LEVELS.length) - 1];
  let packet;
  try { packet = JSON.parse(prompt); } catch { return clip(String(prompt), rule.text * 4); }
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) return clip(String(prompt), rule.text * 4);
  const keep = (value, limit) => Array.isArray(value) && value.length > limit ? value.slice(-limit) : value;
  const shorten = (value, depth = 0) => {
    if (typeof value === 'string') return clip(value, rule.text);
    if (depth > 8 || !value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(item => shorten(item, depth + 1));
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shorten(item, depth + 1)]));
  };
  const result = shorten({
    ...packet,
    ...(packet.recent_section_observations ? { recent_section_observations: keep(packet.recent_section_observations, rule.observations) } : {}),
    ...(packet.completed_sections ? { completed_sections: keep(packet.completed_sections, rule.completed) } : {}),
    ...(Array.isArray(packet.authored_flow) && packet.authored_flow.length > rule.flow ? { authored_flow: packet.authored_flow.slice(0, rule.flow) } : {}),
    ...(packet.next_action_candidates?.ranked ? { next_action_candidates: { ...packet.next_action_candidates, ranked: packet.next_action_candidates.ranked.slice(0, rule.ranked) } } : {})
  });
  result.context_compaction = { level, note: 'Evidence text was shortened to save tokens. Use browser_find or browser_snapshot for any control or fact that is missing; never guess a ref.' };
  return JSON.stringify(result);
}

function createModelGovernor({ budget = DEFAULT_BUDGET, onEvent = () => {} } = {}) {
  const limit = Number.isFinite(Number(budget)) && Number(budget) > 0 ? Math.round(Number(budget)) : DEFAULT_BUDGET;
  const totals = { prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0, total_tokens: 0, calls: 0 };
  const phases = new Map();
  let compactions = 0, recoveries = 0;
  const record = (phase, usage = {}) => {
    const prompt = count(usage.prompt_tokens), completion = count(usage.completion_tokens);
    const cached = count(usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens), total = count(usage.total_tokens) || prompt + completion;
    for (const target of [totals, phases.get(phase) || phases.set(phase, { prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0, total_tokens: 0, calls: 0 }).get(phase)]) {
      target.prompt_tokens += prompt; target.completion_tokens += completion; target.cached_tokens += cached; target.total_tokens += total; target.calls += 1;
    }
  };
  const pressure = () => totals.total_tokens / limit;
  const snapshot = () => ({ ...totals, budget: limit, used_ratio: Number(pressure().toFixed(3)), compactions, recoveries,
    by_phase: Object.fromEntries([...phases].map(([phase, value]) => [phase, { ...value }])) });

  /**
   * @param request   {phase, prompt, timeoutMs, ...} for the model port
   * @param send      async request => response (the model port, already guarded by the caller)
   * @param remaining () => milliseconds left in the build allowance
   */
  async function run({ request, send, remaining = () => Infinity }) {
    if (totals.total_tokens >= limit) {
      throw Object.assign(new Error('The build reached its model token allowance. Saved sections remain available; raise the allowance or build the rest separately.'),
        { code: 'AUTOMATION_TOKEN_BUDGET_EXHAUSTED', statusCode: 422, nonRetryable: true, failure_stage: 'model', token_usage: snapshot() });
    }
    let current = request;
    if (pressure() >= PRESSURE_AT && !request.keepContext) {
      compactions += 1;
      current = { ...request, prompt: compactPrompt(request.prompt, 1) };
      onEvent({ kind: 'compacted', phase: request.phase, level: 1, used_ratio: Number(pressure().toFixed(3)) });
    }
    try { return await send(current, record); }
    catch (error) {
      if (classify(error) !== 'compact' || request.keepContext || remaining() < MIN_RETRY_WINDOW_MS) throw error;
      recoveries += 1;
      compactions += 1;
      onEvent({ kind: 'recovered', phase: request.phase, code: error.code || error.provider_failure_code || 'MODEL_ERROR' });
      // A second, cheaper attempt: shorter evidence, and no more than the time that remains.
      return send({ ...request, prompt: compactPrompt(request.prompt, 2), timeoutMs: Math.max(5000, Math.min(Number(request.timeoutMs) || remaining(), remaining() - 5000)) }, record);
    }
  }
  return { run, record, snapshot, pressure, limit };
}

module.exports = { createModelGovernor, compactPrompt, classify, DEFAULT_BUDGET };
