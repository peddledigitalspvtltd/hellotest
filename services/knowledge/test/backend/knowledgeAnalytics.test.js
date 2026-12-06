const assert = require("node:assert/strict");
const test = require("node:test");
const aggregates = require("../../backend/services/knowledgeAggregates.service");
const contracts = require("../../backend/services/knowledgeContracts.service");
const { readComputedFact } = require("../../backend/services/knowledgeChartGrounding");

// A recording store: vocabulary reads (DISTINCT) and grouped reads are told apart by their SQL.
const store = ({ vocabulary = {}, groups = [], count = 0, log = [] } = {}) => ({
  prepare(sql) {
    return {
      all: async (...params) => {
        log.push({ sql, params });
        if (/GROUP BY/.test(sql)) return groups;
        const dimension = Object.keys(vocabulary).find(name => sql.includes(name === "status" ? ".status)" : `.${name})`));
        return (vocabulary[dimension] || []).map(value => ({ value }));
      },
      get: async (...params) => { log.push({ sql, params }); return { count }; }
    };
  }
});

test("a model-supplied specification is validated against the entity catalog, never executed as written", () => {
  assert.deepEqual(aggregates.normalizeSpec({ entity: "defects", group_by: ["status", "severity"], filters: { priority: ["High", "high", "critical"] } }),
    { entity: "bug", qualifiers: [], where: { priority: ["high", "critical"] }, groupBy: ["status", "severity"] });
  assert.deepEqual(aggregates.normalizeSpec({ entity: "test_runs", measure: "average_duration", group_by: "status" }),
    { entity: "execution", qualifiers: [], metric: "average", groupBy: "status" });
  assert.deepEqual(aggregates.normalizeSpec({ entity: "test_results", group_by: "status", days: 14 }),
    { entity: "execution_result", qualifiers: [], groupBy: "status", days: 14 });
  const rejected = [
    [{ entity: "defects; DROP TABLE feedback" }, /Unknown entity/],
    [{ entity: "test_runs", group_by: "severity" }, /cannot be grouped by severity/],
    [{ entity: "defects", group_by: ["status", "priority", "severity"] }, /at most two/],
    [{ entity: "defects", filters: { assignee: "me" } }, /cannot be filtered by assignee/],
    [{ entity: "defects", days: 90 }, /days must be/],
    [{ entity: "defects", days: 7, group_by: ["status", "severity"] }, /at most one dimension/],
    [{ entity: "defects", measure: "average_duration" }, /no measured duration/],
    [{ entity: "test_runs", measure: "average_duration", days: 7 }, /cannot be combined/],
    [{ entity: "defects", measure: "sum" }, /measure must be/],
    [{ entity: "defects", filters: { status: [] } }, /needs 1 to 6 values/]
  ];
  for (const [input, message] of rejected) assert.throws(() => aggregates.normalizeSpec(input), message, JSON.stringify(input));
  assert.throws(() => aggregates.normalizeSpec(null), /specification object/);
});

test("explicit filters are bound parameters and test cases can be broken down by automation status", async () => {
  const log = [];
  const result = await aggregates.compute({ projectId: "p1", appTypeId: "a1",
    spec: aggregates.normalizeSpec({ entity: "test_cases", group_by: "automation_status", filters: { priority: ["high", "critical"] } }),
    store: store({ log, groups: [{ label: "automated", count: 4 }, { label: null, count: 2 }] }) });
  assert.deepEqual(result.series, [{ label: "automated", value: 4 }, { label: "No automation status set", value: 2 }]);
  assert.deepEqual(result.filters, { priority: ["high", "critical"] });
  const grouped = log.find(entry => /GROUP BY/.test(entry.sql));
  assert.match(grouped.sql, /LOWER\(test_cases\.priority\) IN \(\?, \?\)/);
  assert.deepEqual(grouped.params, ["p1", "a1", "high", "critical"]);
  assert.ok(!/critical|automated/.test(grouped.sql.replace(/automation_status/g, "")), "values never appear in SQL text");
  assert.equal(await aggregates.compute({ projectId: "p1", spec: { entity: "execution", qualifiers: [], where: { severity: ["high"] } }, store: store() }), null, "executions have no severity");
});

test("a daily trend can be split by one dimension and every day carries every observed group", async () => {
  const result = await aggregates.compute({ projectId: "p1", observedAt: new Date("2026-11-30T05:30:00Z"),
    spec: aggregates.normalizeSpec({ entity: "test_results", group_by: "status", days: 3 }),
    store: store({ groups: [{ label: "2026-11-28", label_2: "failed", count: 2 }, { label: "2026-11-28", label_2: "passed", count: 5 }, { label: "2026-11-29", label_2: "passed", count: 1 }] }) });
  assert.equal(result.group_by, "day and status");
  assert.deepEqual(result.group_dimensions, ["day", "status"]);
  assert.deepEqual(result.series.map(item => [item.label, item.value]), [
    ["2026-11-27 · failed", 0], ["2026-11-27 · passed", 0], ["2026-11-28 · failed", 2], ["2026-11-28 · passed", 5],
    ["2026-11-29 · failed", 0], ["2026-11-29 · passed", 1]]);
  assert.equal(result.total, 8);
  assert.equal(result.partition, true);
  const tooWide = await aggregates.compute({ projectId: "p1", observedAt: new Date("2026-11-30T05:30:00Z"), spec: { entity: "bug", qualifiers: [], groupBy: "priority", days: 30 },
    store: store({ groups: Array.from({ length: 4 }, (_, index) => ({ label: "2026-11-01", label_2: `p${index}`, count: 1 })) }) });
  assert.equal(tooWide, null, "30 days x 4 groups exceeds the exact-matrix budget and is declined, not sampled");
});

test("analyze reports valid values for a near-miss filter instead of answering zero", async () => {
  const gap = await aggregates.analyze({ projectId: "p1", spec: aggregates.normalizeSpec({ entity: "defects", filters: { status: "fail" } }),
    store: store({ vocabulary: { status: ["open", "closed"] } }) });
  assert.match(gap.gap, /No status value matches "fail"/);
  assert.deepEqual(gap.vocabulary.status, ["open", "closed"]);
  assert.equal(gap.hit, undefined);

  const ok = await aggregates.analyze({ projectId: "p1", observedAt: new Date("2026-11-30T05:30:00Z"),
    spec: aggregates.normalizeSpec({ entity: "defects", group_by: ["status", "severity"] }),
    store: store({ vocabulary: { status: ["open"], severity: ["high"] }, groups: [{ label: "open", label_2: "high", count: 3 }, { label: "open", label_2: "low", count: 1 }] }) });
  assert.equal(ok.hit.source_id, "live-project-p1-aggregate-bugs");
  const fact = readComputedFact(ok.hit, "p1");
  assert.deepEqual(fact.series.map(item => item.parts), [["open", "high"], ["open", "low"]], "parts let a stacked chart be checked cell by cell");
  assert.equal(fact.total, 4);
});

const matrix = { computed_fact: true, metric: "count", entity: "defects", group_by: "status and severity", group_dimensions: ["status", "severity"],
  complete: true, partition: true, total: 10, series: [
    { label: "open · high", value: 3 }, { label: "open · low", value: 2 }, { label: "closed · high", value: 1 }, { label: "closed · low", value: 4 }] };
const evidence = (content = matrix) => ({ evidence_id: "computed", source_id: "live-project-project-aggregate-bugs", source_kind: "live_project", source_ref_id: "project",
  title: "Computed count of defects by status and severity", content: JSON.stringify(content), is_current: true });
const packet = (question, hits) => contracts.buildContextPacket({ retrievalRequest: contracts.buildRetrievalRequest({ projectId: "project", query: question }),
  evidence: hits, authorization: { enforced: true } });
const answer = (context, presentation, claims = [{ statement: "Open defects are mostly high severity.", citation_ids: ["computed"] }]) =>
  contracts.buildAnswerContract({ contextPacket: context, outcome: { status: "answered", answer_structure: { supported_claims: claims, presentation } } });
const stackedPayload = (items) => ({ recommended_type: "STACKED_BAR_CHART", structured_payload: { title: "ignored", items } });
const exactItems = () => [
  { label: "open", segments: [{ label: "high", value: 3 }, { label: "low", value: 2 }], evidence_ids: ["computed"] },
  { label: "closed", segments: [{ label: "high", value: 1 }, { label: "low", value: 4 }], evidence_ids: ["computed"] }];

test("a stacked bar chart is accepted only when every category, segment and value equals the native calculation", () => {
  const context = packet("Show defects by status and severity as a stacked bar chart", [evidence()]);
  const accepted = answer(context, stackedPayload(exactItems()));
  assert.equal(accepted.presentation.recommended_type, "STACKED_BAR_CHART");
  assert.equal(accepted.grounding.presentation_rejected, false);
  assert.deepEqual(accepted.presentation.structured_payload.items.map(item => item.label), ["open", "closed"]);

  const wrong = exactItems();
  wrong[0].segments[0].value = 30;
  const corrected = answer(context, stackedPayload(wrong));
  assert.equal(corrected.grounding.presentation_rejected, true);
  assert.deepEqual(corrected.presentation.structured_payload.items, accepted.presentation.structured_payload.items, "the server draws the exact native result instead");

  const invented = exactItems();
  invented[1].segments.push({ label: "critical", value: 9 });
  assert.equal(answer(context, stackedPayload(invented)).grounding.presentation_rejected, true);
});

test("a two-dimension count is drawn stacked when the model offers prose or a flat chart, and as a grid on request", () => {
  const prose = answer(packet("Break down defects by status and severity as a chart", [evidence()]), undefined);
  assert.equal(prose.presentation.recommended_type, "STACKED_BAR_CHART");
  const flat = answer(packet("Chart defects by status and severity", [evidence()]), { recommended_type: "BAR_CHART", structured_payload: { items: matrix.series.map(item => ({ ...item, evidence_ids: ["computed"] })) } });
  assert.equal(flat.presentation.recommended_type, "STACKED_BAR_CHART");
  const pie = answer(packet("Chart defects by status and severity", [evidence()]), { recommended_type: "PIE_CHART", structured_payload: { items: matrix.series.map(item => ({ ...item, evidence_ids: ["computed"] })) } });
  assert.equal(pie.presentation.recommended_type, "STACKED_BAR_CHART", "a pie cannot honestly show two dimensions");

  const grid = answer(packet("Show defects by status and severity in a table", [evidence()]), undefined);
  assert.equal(grid.presentation.recommended_type, "TABLE");
  assert.deepEqual(grid.presentation.structured_payload.columns.map(column => column.label), ["Status", "high", "low", "Total"]);
  assert.deepEqual(grid.presentation.structured_payload.rows.map(row => Object.values(row.cells)), [["open", "3", "2", "5"], ["closed", "1", "4", "5"]]);
});

test("a malformed or oversized two-dimension fact is not trusted as a chart source", () => {
  assert.equal(readComputedFact(evidence({ ...matrix, group_dimensions: ["status"] }), "project"), null);
  assert.equal(readComputedFact(evidence({ ...matrix, series: [{ label: "open", value: 10 }] }), "project"), null, "labels must carry both parts");
  const wide = { ...matrix, series: Array.from({ length: 73 }, (_, index) => ({ label: `d${index} · x`, value: 1 })), total: 73 };
  assert.equal(readComputedFact(evidence(wide), "project"), null);
  const ok = { ...matrix, series: Array.from({ length: 72 }, (_, index) => ({ label: `d${index} · x`, value: 1 })), total: 72 };
  assert.equal(readComputedFact(evidence(ok), "project").series.length, 72);
});

test("a request that cites several native calculations gets one exact visual per calculation", () => {
  const second = { computed_fact: true, metric: "count", entity: "test runs", group_by: "status", complete: true, partition: true, total: 10,
    series: [{ label: "passed", value: 8 }, { label: "failed", value: 2 }] };
  const hits = [evidence(), { ...evidence(second), evidence_id: "second", source_id: "live-project-project-aggregate-runs", title: "Computed count of test runs by status" }];
  const context = packet("Show defects by status and severity and the test run status split", hits);
  const claims = [{ statement: "Defects split across status and severity.", citation_ids: ["computed"] }, { statement: "Most runs passed.", citation_ids: ["second"] }];
  const result = answer(context, undefined, claims);
  assert.equal(result.presentation.recommended_type, "STACKED_BAR_CHART");
  assert.equal(result.additional_presentations.length, 1);
  assert.equal(result.additional_presentations[0].recommended_type, "PIE_CHART", "a complete partition is shown as shares");
  assert.deepEqual(result.additional_presentations[0].structured_payload.items.map(item => [item.label, item.value]), [["passed", 8], ["failed", 2]]);
  assert.ok(result.additional_presentations[0].structured_payload.items.every(item => item.evidence_ids[0] === "second"));
  const single = answer(packet("Show defects by status and severity", [evidence()]), undefined);
  assert.equal(single.additional_presentations, undefined, "one calculation has no supplementary visual");
  const plain = answer(packet("Show defects by status and severity and the run split in plain text", hits), undefined, claims);
  assert.equal(plain.additional_presentations, undefined);
});

test("copied and exported answers carry stacked charts and every additional visual as text", () => {
  const second = { computed_fact: true, metric: "count", entity: "test runs", group_by: "status", complete: true, partition: true, total: 10,
    series: [{ label: "passed", value: 8 }, { label: "failed", value: 2 }] };
  const hits = [evidence(), { ...evidence(second), evidence_id: "second", source_id: "live-project-project-aggregate-runs", title: "Computed count of test runs by status" }];
  const claims = [{ statement: "Defects split across status and severity.", citation_ids: ["computed"] }, { statement: "Most runs passed.", citation_ids: ["second"] }];
  const context = packet("Show defects by status and severity and the test run status split", hits);
  const content = contracts.applyAnswerContract({}, answer(context, undefined, claims), context).content;
  assert.match(content, /- open · high 3, low 2 \(total 5\) \[computed\]/);
  assert.match(content, /- passed · 8 \[second\]/);
  assert.doesNotMatch(content, /undefined/);
});

test("a stacked chart request uses the cited calculation that has two dimensions, and never degrades to a pie", () => {
  const flat = { computed_fact: true, metric: "count", entity: "test runs", group_by: "status", complete: true, partition: true, total: 10,
    series: [{ label: "passed", value: 8 }, { label: "failed", value: 2 }] };
  const runs = { ...evidence(flat), evidence_id: "runs", source_id: "live-project-project-aggregate-runs", title: "Computed count of test runs by status" };
  const claims = [{ statement: "Runs passed mostly.", citation_ids: ["runs"] }, { statement: "Defects split across status and severity.", citation_ids: ["computed"] }];
  const both = answer(packet("How healthy is the sprint? Show it as a stacked chart.", [runs, evidence()]), undefined, claims);
  assert.equal(both.presentation.recommended_type, "STACKED_BAR_CHART", "the calculation that can be stacked is the primary visual");
  assert.ok(both.presentation.structured_payload.items.every(item => item.evidence_ids[0] === "computed"));
  const onlyFlat = answer(packet("How healthy is the sprint? Show it as a stacked chart.", [runs]), undefined, [claims[0]]);
  assert.equal(onlyFlat.presentation.recommended_type, "BAR_CHART", "one dimension cannot be stacked, but it is still drawn, not turned into shares");
});

test("an answer the evidence cannot support says which sources were reviewed", () => {
  const reviewed = answer(packet("What is the pager phone number?", [{ ...evidence(), title: "Settlement Reconciliation Runbook" }]), undefined, []);
  assert.equal(reviewed.status, "insufficient_context");
  assert.match(reviewed.summary, /reviewed: Settlement Reconciliation Runbook\)/);
  const none = answer(packet("What is the pager phone number?", []), undefined, []);
  assert.match(none.summary, /does not support a grounded answer yet/);
});

test("a bulleted or numbered request over an exact calculation lists each group instead of drawing a chart", () => {
  const flat = { computed_fact: true, metric: "count", entity: "test runs", group_by: "status", complete: true, partition: true, total: 10,
    series: [{ label: "completed", value: 5 }, { label: "failed", value: 5 }] };
  const runs = { ...evidence(flat), evidence_id: "runs", source_id: "live-project-project-aggregate-runs", title: "Computed count of test runs by status" };
  const claims = [{ statement: "Five runs completed and five failed.", citation_ids: ["runs"] }];
  const bullets = answer(packet("Break down test runs by status as bullets.", [runs]), undefined, claims);
  assert.equal(bullets.presentation.recommended_type, "BULLET_LIST");
  assert.deepEqual(bullets.presentation.structured_payload.items.map(item => item.text), ["completed · 5", "failed · 5"]);
  assert.equal(bullets.presentation.structured_payload.ordered, undefined);
  const numbered = answer(packet("Break down test runs by status as a numbered list.", [runs]), undefined, claims);
  assert.equal(numbered.presentation.structured_payload.ordered, true);
  assert.ok(numbered.presentation.structured_payload.items.every(item => item.evidence_ids[0] === "runs"));
  const pie = answer(packet("Break down test runs by status as a pie chart.", [runs]), undefined, claims);
  assert.equal(pie.presentation.recommended_type, "PIE_CHART", "a chart request is unchanged");
});
