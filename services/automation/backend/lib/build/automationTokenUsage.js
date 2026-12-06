'use strict';
const USAGE_KEYS = ['calls', 'prompt_tokens', 'completion_tokens', 'cached_tokens', 'total_tokens', 'budget', 'compactions', 'recoveries'];
/** What a build cost the model: counts only, never content. */
function publicTokenUsage(usage) {
  if (!usage || typeof usage !== 'object') return undefined;
  const result = Object.fromEntries(USAGE_KEYS.filter(key => Number.isSafeInteger(usage[key]) && usage[key] >= 0).map(key => [key, usage[key]]));
  if (Number.isFinite(usage.used_ratio) && usage.used_ratio >= 0) result.used_ratio = Math.round(usage.used_ratio * 1000) / 1000;
  return Object.keys(result).length ? result : undefined;
}


module.exports = { publicTokenUsage };
