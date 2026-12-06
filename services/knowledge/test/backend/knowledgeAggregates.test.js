const test = require("node:test");
const assert = require("node:assert/strict");
const aggregates = require("../../backend/services/knowledgeAggregates.service");
const permissions = require("@hellotest/platform/backend/services/permission.service");
const flags = require("@hellotest/platform/backend/services/featureFlag.service");

test("simple count questions are recognised with the entity and qualifier they name", () => {
  assert.deepEqual(aggregates.detect("How many open defects are there?"), { entity: "bug", qualifiers: ["open"] });
  assert.deepEqual(aggregates.detect("what is the number of test cases"), { entity: "test_case", qualifiers: [] });
  assert.deepEqual(aggregates.detect("How many failing test runs do we have?"), { entity: "execution", qualifiers: ["failed"] });
  assert.deepEqual(aggregates.detect("Total number of stories that are done"), { entity: "requirement", qualifiers: ["done"] });
  assert.deepEqual(aggregates.detect("how many critical bugs"), { entity: "bug", qualifiers: ["critical"] });
});

test("automation states on Test Cases become exact automation_status filters, and only for Test Cases", () => {
  assert.deepEqual(aggregates.detect("How many test cases are not automated?"), { entity: "test_case", qualifiers: [], where: { automation_status: ["not_automated"] } });
  assert.deepEqual(aggregates.detect("how many unautomated test cases do we have"), { entity: "test_case", qualifiers: [], where: { automation_status: ["not_automated"] } });
  assert.deepEqual(aggregates.detect("How many test cases are automated?"), { entity: "test_case", qualifiers: [], where: { automation_status: ["ready"] } });
  assert.deepEqual(aggregates.detect("number of automation ready test cases"), { entity: "test_case", qualifiers: [], where: { automation_status: ["ready"] } });
  assert.deepEqual(aggregates.detect("How many test cases are partially automated?"), { entity: "test_case", qualifiers: [], where: { automation_status: ["incomplete"] } });
  // "not automated" must win over the shorter "automated", and another entity never takes an automation filter.
  assert.equal(aggregates.detect("How many defects are not automated?"), null);
  assert.equal(aggregates.detect("How many test cases are not automated and also flaky?"), null, "an unknown extra condition is declined, not dropped");
});

test("only complete typed grouping, duration, comparison and calendar intents are recognised", () => {
  assert.deepEqual(aggregates.detect("Show defect counts by severity in a pie chart"), { entity: "bug", qualifiers: [], groupBy: "severity" });
  assert.deepEqual(aggregates.detect("Show a priority breakdown of defects"), { entity: "bug", qualifiers: [], groupBy: "priority" });
  assert.deepEqual(aggregates.detect("Defect breakdown by status/priority"), { entity: "bug", qualifiers: [], groupBy: ["status", "priority"] });
  assert.deepEqual(aggregates.detect("Break down open defects by priority"), { entity: "bug", qualifiers: ["open"], groupBy: "priority" });
  assert.equal(aggregates.detect("Test Runs by priority"), null);
  assert.equal(aggregates.detect("Defect breakdown by status and priority this sprint"), null);
  assert.deepEqual(aggregates.detect("What is the average test run duration?"), { entity: "execution", qualifiers: [], metric: "average" });
  assert.deepEqual(aggregates.detect("Show the average test run duration in plain text"), { entity: "execution", qualifiers: [], metric: "average" });
  assert.deepEqual(aggregates.detect("Show defect counts by severity as bullet points"), { entity: "bug", qualifiers: [], groupBy: "severity" });
  assert.deepEqual(aggregates.detect("What is the mean execution time of failed test results?"), { entity: "execution_result", qualifiers: ["failed"], metric: "average" });
  assert.deepEqual(aggregates.detect("Compare the average duration of passed versus failed test runs"), {
    entity: "execution", qualifiers: ["passed", "failed"], metric: "average", comparison: true
  });
  assert.deepEqual(aggregates.detect("Daily defect count over the last 7 days as a line chart"), { entity: "bug", qualifiers: [], days: 7 });
  assert.deepEqual(aggregates.detectWithHistory("What about closed ones?", [{ role: "user", content: "How many open defects are there?" }]), {
    entity: "bug", qualifiers: ["closed"], previousQualifier: "open"
  });
  for (const question of ["Count only mobile defects", "How many open defects were created this week?", "How many open bugs tagged urgent?",
    "Average defects per test run", "Average test run duration in seconds", "Open or critical defect counts", "Count by day", "Daily defect counts in the last 60 days",
    "Count resolved defects by day for the last 7 days that users reopened", "Daily count of closed defects by closure date over the last 7 days"])
    assert.equal(aggregates.detect(question), null, question);
});

test("a question that is richer than a total is declined, never answered with an unqualified number", () => {
  for (const question of [
    "How many defects were opened last sprint?",
    "How many failed runs per release?",
    "How many stories are assigned to Priya?",
    "How many defects since January?",
    "How many test cases in the checkout module?",
    "How many defects by assignee?",
    "What is the defect lifecycle?",
    "Tell me about the open defects",
    "how many tests"
  ]) assert.equal(aggregates.detect(question), null, question);
});

const store = ({ statuses = ["open", "closed"], severities = ["critical", "low"], count = 7, mean = {}, groups = [], log = [] } = {}) => ({
  prepare(sql) {
    return {
      all: async (...params) => {
        if (/GROUP BY/.test(sql)) { log.push({ sql, params }); return groups; }
        log.push(sql);
        return (/severity/.test(sql) ? severities : statuses).map((value) => ({ value }));
      },
      get: async (...params) => { log.push({ sql, params }); return /AVG\(/.test(sql) ? mean : { count }; }
    };
  }
});

test("duration aggregates return scoped measured sample sizes and preserve null when no duration exists", async () => {
  const log = [];
  const result = await aggregates.compute({ projectId: "p1", appTypeId: "app1", spec: { entity: "execution", qualifiers: [], metric: "average" },
    store: store({ log, mean: { value: "2500.25", sample_count: "2" } }) });
  assert.equal(result.value, 2500.25);
  assert.equal(result.unit, "milliseconds");
  assert.equal(result.sample_count, 2);
  assert.match(result.query, /executions\.project_id = :project_id AND executions\.app_type_id = :app_type_id/);
  assert.match(result.query, /executions\.status IN \('passed', 'failed'/);
  assert.match(log[0].sql, /EXTRACT\(EPOCH FROM/);
  assert.deepEqual(log[0].params, ["p1", "app1"]);
  const empty = await aggregates.compute({ projectId: "p1", spec: { entity: "execution_result", qualifiers: [], metric: "average" },
    store: store({ mean: { value: null, sample_count: "0" } }) });
  assert.equal(empty.value, null);
  assert.equal(empty.sample_count, 0);
});

test("grouped counts include every returned bucket, while comparisons validate matching dimensions and never claim a partition", async () => {
  const grouped = await aggregates.compute({ projectId: "p1", spec: { entity: "bug", qualifiers: [], groupBy: "severity" },
    store: store({ groups: [{ label: "critical", count: 2 }, { label: "low", count: 1 }, { label: null, count: 1 }] }) });
  assert.deepEqual(grouped.series, [{ label: "critical", value: 2 }, { label: "low", value: 1 }, { label: "No severity set", value: 1 }]);
  assert.equal(grouped.total, 4);
  assert.equal(grouped.complete, true);
  assert.equal(grouped.partition, true);
  const compare = { entity: "bug", qualifiers: ["open", "closed"], comparison: true };
  const log = [];
  const compared = await aggregates.compute({ projectId: "p1", spec: compare,
    store: store({ log, groups: [{ label: "closed", count: 4 }, { label: "open", count: 7 }] }) });
  assert.deepEqual(compared.series, [{ label: "open", value: 7 }, { label: "closed", value: 4 }]);
  assert.deepEqual(compared.difference, { value: 3, higher_label: "open" });
  assert.equal(compared.partition, false);
  assert.deepEqual(log.find(entry => entry.params).params, ["p1", "open", "closed"]);
  assert.equal(await aggregates.compute({ projectId: "p1", spec: { ...compare, qualifiers: ["open", "critical"] }, store: store() }), null);
  assert.equal(await aggregates.compute({ projectId: "p1", spec: { ...compare, comparison: false, qualifiers: ["open"], previousQualifier: "critical" }, store: store() }), null);
  assert.equal(await aggregates.compute({ projectId: "p1", spec: { entity: "bug", qualifiers: [], groupBy: "status" },
    store: store({ groups: Array.from({ length: 13 }, (_, index) => ({ label: `bucket ${index}`, count: 1 })) }) }), null);
});

test("defect status and priority form one complete, scoped count partition", async () => {
  const log = [];
  const result = await aggregates.compute({ projectId: "p1", appTypeId: "a1",
    spec: aggregates.detect("Defects by status and priority in a table"),
    store: store({ log, groups: [{ label: "closed", label_2: "high", count: 2 }, { label: "open", label_2: null, count: 3 }] }) });
  assert.equal(result.group_by, "status and priority");
  assert.deepEqual(result.series, [{ label: "closed · high", value: 2 }, { label: "open · No priority set", value: 3 }]);
  assert.equal(result.total, 5);
  assert.equal(result.partition, true);
  assert.match(log[0].sql, /GROUP BY LOWER\(feedback\.status\), LOWER\(feedback\.priority\)/);
  assert.deepEqual(log[0].params, ["p1", "a1", "a1"]);
});

test("daily counts bind a full UTC window, fill days with no records and exclude the incomplete day", async () => {
  const log = [];
  const result = await aggregates.compute({ projectId: "p1", observedAt: new Date("2026-11-30T05:30:00Z"), spec: { entity: "execution", qualifiers: [], days: 3 },
    store: store({ log, groups: [{ label: "2026-11-28", count: 2 }] }) });
  assert.deepEqual(result.period, { start_date: "2026-11-27", end_date_exclusive: "2026-11-30", time_zone: "UTC", complete_calendar_days: 3 });
  assert.deepEqual(result.series, [{ label: "2026-11-27", value: 0 }, { label: "2026-11-28", value: 2 }, { label: "2026-11-29", value: 0 }]);
  assert.deepEqual(log[0].params, ["p1", "2026-11-27T00:00:00.000Z", "2026-11-30T00:00:00.000Z"]);
  assert.match(log[0].sql, /GROUP BY TO_CHAR\(executions.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'\)/);
});

test("a count is computed by a typed, parameterised query and reports the query it ran", async () => {
  const log = [];
  const result = await aggregates.compute({ projectId: "p1", spec: { entity: "bug", qualifiers: ["open", "critical"] }, store: store({ log }) });
  assert.equal(result.value, 7);
  assert.deepEqual(result.filters, { status: "open", severity: "critical" });
  const executed = log.find((entry) => entry.params);
  assert.deepEqual(executed.params, ["p1", "open", "critical"], "values are bound parameters, never interpolated");
  assert.ok(!/open|critical/.test(executed.sql.replace(/LOWER\(feedback\.(?:status|severity)\)/g, "")), "no value appears in the SQL text");
  assert.match(result.query, /SELECT COUNT\(\*\)::INTEGER AS count FROM feedback WHERE feedback\.project_id = :project_id AND LOWER\(feedback\.status\) = 'open'/);
});

test("a qualifier the project does not use is declined rather than counted as zero", async () => {
  assert.equal(await aggregates.compute({ projectId: "p1", spec: { entity: "bug", qualifiers: ["blocked"] }, store: store() }), null);
  assert.equal(await aggregates.compute({ projectId: "p1", spec: { entity: "test_case", qualifiers: ["critical"] }, store: store() }), null, "test cases have no severity");
});

test("the fact is evidence that says it was computed and names its query, and is bound to one caller's view permission", async (t) => {
  t.mock.method(permissions, "hasPermission", async (user, permission) => user.id === "viewer" && permission === "feedback.view");
  t.mock.method(flags, "areEnabled", async () => true);
  const at = () => new Date("2026-11-16T09:00:00Z");
  const [fact] = await aggregates.hits({ projectId: "p1", user: { id: "viewer" }, question: "How many open defects are there?", store: store(), now: at });
  assert.equal(fact.source_kind, "live_project");
  assert.equal(fact.source_id, "live-project-p1-aggregate-bugs");
  assert.ok(Object.keys(aggregates.SCOPE_PERMISSIONS).includes("aggregate-bugs"));
  assert.deepEqual(aggregates.SCOPE_PERMISSIONS["aggregate-bugs"], ["feedback.view"]);
  const body = JSON.parse(fact.content);
  assert.equal(body.computed_fact, true);
  assert.equal(body.value, 7);
  assert.equal(body.as_of, "2026-11-16T09:00:00.000Z");
  assert.match(body.query, /COUNT\(\*\)/);
  assert.equal(fact.citation.id, `K-${fact.chunk_id}`);
  const [again] = await aggregates.hits({ projectId: "p1", user: { id: "viewer" }, question: "How many open defects are there?", store: store(), now: at });
  assert.equal(again.chunk_id, fact.chunk_id, "the same fact has the same identity");
  assert.deepEqual(await aggregates.hits({ projectId: "p1", user: { id: "stranger" }, question: "How many open defects are there?", store: store(), now: at }), [], "no view permission, no number");
  assert.deepEqual(await aggregates.hits({ projectId: "p1", user: null, question: "How many open defects are there?", store: store() }), []);
  assert.deepEqual(await aggregates.hits({ projectId: "p1", user: { id: "viewer" }, question: "Describe the checkout flow", store: store() }), []);
  const input = { projectId: "p1", user: { id: "viewer" }, question: "How many open defects are there?", store: store() };
  for (const filters of [{ requested_scopes: [] }, { requested_scopes: ["runs"] }, { source_kinds: ["test_case"] }, { source_ids: ["source"] },
    { collection_ids: ["collection"] }, { evidence_scope: { test_case_id: "chosen-case" } }, { as_of: "2026-09-01" }]) {
    assert.deepEqual(await aggregates.hits({ ...input, filters }), [], "an active scope cannot widen into a whole-project number");
  }
});

test("a format request never stops an exact calculation from matching", () => {
  const same = { entity: "execution", qualifiers: [], groupBy: "status" };
  for (const suffix of ["as a numbered list", "as a stacked chart", "as a stacked bar chart", "as bullets", "in a list", "as a donut chart", "as a table", "in plain text"])
    assert.deepEqual(aggregates.detect(`Break down test runs by status ${suffix}.`), same, suffix);
  assert.equal(aggregates.detect("List the test cases that are not automated"), null, "listing records is still not a count");
});

test("grouping by execution mode, automation status or sprint is an exact calculation", () => {
  assert.deepEqual(aggregates.detect("Show test runs by status and execution mode as a stacked chart."), { entity: "execution", qualifiers: [], groupBy: ["status", "execution_mode"] });
  assert.deepEqual(aggregates.detect("Break down test cases by automation status as a table"), { entity: "test_case", qualifiers: [], groupBy: "automation_status" });
  assert.deepEqual(aggregates.detect("How many stories by sprint and status"), { entity: "requirement", qualifiers: [], groupBy: ["sprint", "status"] });
  assert.equal(aggregates.detect("Test runs by status and priority"), null, "an entity without that dimension is not guessed");
  assert.deepEqual(aggregates.detect("How many executions are there?"), { entity: "execution", qualifiers: [] }, "the noun still works on its own");
});
