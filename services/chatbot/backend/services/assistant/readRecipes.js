"use strict";

// Insight questions whose reads are known. A planner model usually asks for them, but it sometimes answers "lookup" with no
// read tools, and the answer then falls back to prose over unrelated sources. These recipes are the safety net: typed,
// read-only calls the same MCP gateway would authorize, used only when the planner proposed nothing.

const ANALYTICS = "hellotest_analytics_query";
const DATABASE = "hellotest_database_query";

const SPRINT_WORD = /\b(?:sprints?|iterations?)\b/i;
const HEALTH_WORD = /\b(?:health|healthy|progress|readiness|on track|burn ?down|how (?:is|are|did) (?:it|they) going)\b/i;
const SPRINT_HEALTH = { test: text => SPRINT_WORD.test(text) && HEALTH_WORD.test(text) };
const PER_DAY = /\b(?:per day|daily|by day|each day|day by day|day[- ]wise)\b/i;
const LAST_DAYS = /\b(?:last|past|previous)\s+(\d{1,2})\s+(?:complete\s+)?days\b/i;
const AUTOMATION_COVERAGE = /\bautomation\s+coverage\b|\bcoverage\b[^.?!]{0,40}\bautomat(?:ion|ed)\b|\bhow much\b[^.?!]{0,40}\bautomated\b/i;
const NOT_AUTOMATED_LIST = /\b(?:list|show|which|what|give)\b[^.?!]{0,60}\btest cases?\b[^.?!]{0,60}\b(?:not automated|non[- ]automated|unautomated|manual(?:ly)?|without automation|not yet automated)\b/i;
const FAILED_RUNS_LIST = /\b(?:which|what|list|show)\b[^.?!]{0,50}\b(?:test )?runs?\b[^.?!]{0,40}\b(?:failed|failing|fail)\b|\bwhat failed\b/i;

const ENTITIES = [
  ["test_results", /\b(?:test )?results?\b|\battempts?\b/i],
  ["defects", /\b(?:defects?|bugs?|issues?)\b/i],
  ["test_runs", /\b(?:test )?runs?\b|\bexecutions?\b/i],
  ["stories", /\bstor(?:y|ies)\b|\brequirements?\b/i],
  ["test_cases", /\btest cases?\b/i]
];

const call = (name, args) => ({ name, arguments: args });

/** @returns {{intent_class: string, calls: Array<{name: string, arguments: object}>, recipe: string}|null} */
function recipeFor(question) {
  const text = String(question || "");
  if (!text.trim()) return null;
  if (SPRINT_HEALTH.test(text)) {
    return { recipe: "sprint_health", intent_class: "aggregate", calls: [
      call(ANALYTICS, { entity: "stories", group_by: ["sprint", "status"] }),
      call(ANALYTICS, { entity: "defects", group_by: ["status"] }),
      call(ANALYTICS, { entity: "test_runs", group_by: ["status"] })
    ] };
  }
  const days = LAST_DAYS.exec(text);
  if (PER_DAY.test(text) && days) {
    const n = Math.min(30, Math.max(2, Number(days[1])));
    const entity = (ENTITIES.find(([, pattern]) => pattern.test(text)) || ["test_results"])[0];
    const byStatus = /\bby\s+(?:status|outcome|result)\b|\bstatus\b/i.test(text);
    return { recipe: "daily_trend", intent_class: "aggregate", calls: [call(ANALYTICS, { entity, days: n, ...(byStatus ? { group_by: ["status"] } : {}) })] };
  }
  if (AUTOMATION_COVERAGE.test(text)) {
    return { recipe: "automation_coverage", intent_class: "aggregate", calls: [
      call(ANALYTICS, { entity: "test_cases", group_by: ["automation_status"] }),
      call(ANALYTICS, { entity: "stories", group_by: ["automation_coverage"] })
    ] };
  }
  if (NOT_AUTOMATED_LIST.test(text)) {
    return { recipe: "not_automated_cases", intent_class: "analytical", calls: [
      call(DATABASE, { entity: "test_cases", fields: ["id", "title", "priority", "status", "automation_status"], filters: [{ field: "automation_status", op: "eq", value: "not_automated" }], limit: 25 })
    ] };
  }
  if (FAILED_RUNS_LIST.test(text)) {
    return { recipe: "failed_runs", intent_class: "analytical", calls: [
      call(DATABASE, { entity: "executions", fields: ["id", "name", "status", "execution_mode", "created_at", "ended_at"], filters: [{ field: "status", op: "eq", value: "failed" }], limit: 25 })
    ] };
  }
  return null;
}

module.exports = { recipeFor };
