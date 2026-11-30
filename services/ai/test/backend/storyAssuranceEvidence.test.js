const assert = require("node:assert/strict");
const test = require("node:test");
const { projectStoryScenarios, groundStoryReview } = require("../../backend/services/storyAssuranceEvidence");

const assignment = "the new user is assigned the selected workspace role";
const scenario = `Scenario: Create approved workspace account
Given ${"the reviewer checked the profile and approved the request ".repeat(12)}
When the administrator saves the account
Then the creator sees one account
And ${assignment}`;

test("Story assurance preserves complete scenarios and rejects a missing assertion already recorded as And", () => {
  const evidence = projectStoryScenarios({ gherkin_scenarios: [scenario] });
  assert.deepEqual(evidence.scenarios, [scenario]);
  const ref = evidence.references.at(-1);
  assert.equal(ref.phase, "then");
  assert.equal(ref.text, assignment);
  assert.equal(projectStoryScenarios({ gherkin_scenarios: [scenario] }).references.at(-1).ref, ref.ref);
  assert.notEqual(projectStoryScenarios({ gherkin_scenarios: [scenario + "\nAnd access is logged"] }).references[3].ref, ref.ref);
  const result = groundStoryReview({
    summary: "The selected workspace role assignment assertion is missing.",
    limitations: [],
    insights: [
      { id: "duplicate", title: "Missing workspace role assignment assertion", explanation: "The selected workspace role is assigned to the account.", recommendation: "Add an assertion that the selected workspace role is assigned." },
      { id: "boundary", title: "Missing unauthorized role assignment check", explanation: "The current scenario checks whether the selected workspace role is assigned.", recommendation: "Check that a different, unauthorized role is rejected." },
      { id: "persistence", title: "Missing persistence assertion for workspace role assignment", explanation: "The selected workspace role is assigned when saving.", recommendation: "Add an assertion that the same workspace role remains assigned after reload." },
      { id: "retry", title: "Missing retry guard", explanation: "The selected workspace role is assigned when saving.", recommendation: "Add an assertion that a retry avoids sending an extra notification." }
    ],
    dimensions: []
  }, evidence);
  assert.deepEqual(result.insights.map(item => item.id), ["boundary", "persistence", "retry"]);
  assert.match(result.limitations[0], /already asserted/);
  assert.equal(result.story_step_references.at(-1).ref, ref.ref);
});

test("Story assurance omits whole over-budget scenario documents and does not read doc strings as steps", () => {
  const docs = [
    "Feature: roles\nBackground: Setup\nGiven the directory loads\nScenario: valid\nThen post text\n\"\"\"\nThen this is content\n\"\"\"\nAnd show the result",
    ...Array.from({length: 4}, (_, index) => `Scenario: long ${index}\nGiven ${"setup ".repeat(600)}`)
  ];
  const evidence = projectStoryScenarios({ gherkin_scenarios: docs });
  assert.equal(evidence.scenarios[0], docs[0]);
  assert.equal(evidence.omitted, 1);
  assert.ok(evidence.references.every(step => step.text !== "this is content"));
  const result = groundStoryReview({ summary: "Review", insights: [], dimensions: [], limitations: [] }, evidence);
  assert.match(result.limitations[0], /Partial scenario evidence/);
});
