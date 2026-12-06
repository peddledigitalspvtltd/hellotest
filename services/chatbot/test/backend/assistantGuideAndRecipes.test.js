const test = require("node:test");
const assert = require("node:assert/strict");
const { guideAnswer } = require("../../backend/services/assistant/guideAnswer");
const { recipeFor } = require("../../backend/services/assistant/readRecipes");
const catalog = require("../../../knowledge/backend/services/knowledgeProductCatalog.service");

const guideHit = (id, relevance = 1) => {
  const section = catalog.PRODUCT_HELP_SECTIONS.find(item => item.id === id);
  return { chunk_id: `product-help-${id}-2026-12-06`, content: section.content, lexical_rank: relevance, citation: { id: `K-${id}` } };
};
const route = { query_category: "tool_help" };

test("a clearly matching guide is quoted step by step, each step citing the guide", () => {
  const answer = guideAnswer([guideHit("how-to-create-story"), guideHit("how-to-create-release", 0.76)], route, "How do I create a story?");
  const payload = answer.answer_structure.presentation.structured_payload;
  assert.equal(payload.ordered, true);
  assert.ok(payload.items.length >= 5);
  assert.ok(payload.items.every(item => item.evidence_ids[0] === "K-how-to-create-story" && !item.text.includes("**")));
  assert.match(answer.content, /^1\. Open Stories/);
  assert.equal(answer.safety.model_synthesis_completed, false);
  // Every claim is one of the guide's own lines, so nothing is paraphrased.
  const guide = catalog.PRODUCT_HELP_SECTIONS.find(item => item.id === "how-to-create-story").content.replace(/\*\*/g, "");
  for (const claim of answer.answer_structure.supported_claims) assert.ok(guide.includes(claim.statement.replace(/^(?:Before you start|Result): /, "")), claim.statement);
});

test("the guide is not quoted when it would drop part of the question or answer a different one", () => {
  const hits = [guideHit("how-to-report-defect")];
  assert.equal(guideAnswer(hits, route, "How do I create a test run and report a defect from a failed result?"), null, "two actions: the model combines guides");
  assert.equal(guideAnswer([guideHit("how-to-use-sprint-automator")], route, "What do I need before running Sprint Automator?"), null, "a prerequisite question is not the whole procedure");
  assert.equal(guideAnswer([guideHit("how-to-create-run"), guideHit("how-to-report-defect", 0.9)], route, "How do I handle a failed result?"), null, "two guides about as relevant");
  assert.equal(guideAnswer([guideHit("how-to-create-story", 0.5)], route, "How do I create a story?"), null, "a weak match is left to the model");
  assert.equal(guideAnswer(hits, { query_category: "project_facts" }, "How do I report a defect?"), null, "project questions never use the shortcut");
});

test("insight questions the planner may skip have typed read recipes", () => {
  assert.equal(recipeFor("How healthy is Sprint 26.12.5? Show it as a stacked chart.").recipe, "sprint_health");
  const trend = recipeFor("Show test results per day for the last 7 days as a stacked chart by status.");
  assert.equal(trend.recipe, "daily_trend");
  assert.equal(trend.calls[0].arguments.days, 7);
  assert.deepEqual(trend.calls[0].arguments.group_by, ["status"]);
  assert.equal(recipeFor("What is our automation coverage?").recipe, "automation_coverage");
  assert.equal(recipeFor("List the test cases that are not automated as a table.").recipe, "not_automated_cases");
  assert.equal(recipeFor("Which runs failed and why? Answer in bullets.").recipe, "failed_runs");
  assert.equal(recipeFor("How do I create a story?"), null);
});
