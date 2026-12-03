const assert = require("node:assert/strict");
const test = require("node:test");
const contracts = require("../../backend/services/knowledgeContracts.service");

const evidence = (id, content, extra = {}) => ({ evidence_id: id, source_id: `source-${id}`, content, is_current: true, ...extra });
const packet = (question, hits, budgets) => contracts.buildContextPacket({ retrievalRequest: contracts.buildRetrievalRequest({ projectId: "project", query: question, budgets }),
  evidence: hits, authorization: { enforced: true } });
const build = (contextPacket, supported_claims, presentation, trustDeterministic = false) => contracts.buildAnswerContract({ contextPacket,
  outcome: { status: "answered", answer_structure: { supported_claims, presentation } }, trustDeterministic });
const claim = (statement, ...citation_ids) => ({ statement, citation_ids });

test("a narrative composes accepted statements into a single paragraph with exact claim links", () => {
  const first = "A retry retains the original order.";
  const second = "Checkout reports expired cards.";
  const context = packet("How are failed checkouts handled?", [evidence("e1", first), evidence("e2", second)]);
  const answer = build(context, [claim(first, "e1"), claim(second, "e2")]);
  assert.deepEqual(answer.answer.paragraphs, [{ text: `${first} ${second}`, evidence_ids: ["e1", "e2"], claim_ids: ["claim_1", "claim_2"], classification: "SUPPORTED" }]);
  assert.match(contracts.applyAnswerContract({}, answer, context).content, /^A retry retains the original order\. Checkout reports expired cards\. \[e1\] \[e2\]/);
});

test("a grounded Markdown list retains its line breaks alongside a short introduction", () => {
  const introduction = "To review a defect, follow these steps.";
  const steps = "1. Open the Defects page.\n2. Select the defect.";
  const context = packet("How do I review a defect?", [evidence("guide", introduction + "\n" + steps)]);
  const answer = build(context, [claim(introduction, "guide"), claim(steps, "guide")]);
  assert.equal(answer.claims[1].text, steps);
  assert.deepEqual(answer.answer.paragraphs.map(item => item.text), [introduction, steps]);
  assert.ok(contracts.applyAnswerContract({}, answer, context).content.includes(steps));
});

test("bullets and copied output use accepted claims and reject rewritten unsupported statements", () => {
  const text = "The reviewer reruns the checkout workflow.";
  const context = packet("List the verified steps", [evidence("e1", text)]);
  const proposed = { recommended_type: "BULLET_LIST", structured_payload: { items: [{ text, evidence_ids: ["e1"] }] } };
  const answer = build(context, [claim(text, "e1")], proposed);
  assert.deepEqual(answer.presentation, proposed);
  assert.equal(contracts.applyAnswerContract({}, answer, context).content.split(text).length, 2);
  proposed.structured_payload.items[0].text = "The reviewer bypasses verification.";
  assert.equal(build(context, [claim(text, "e1")], proposed).grounding.presentation_rejected, true);
});

const partition = [{ label: "passed", value: 8 }, { label: "failed", value: 2 }];
const fact = (overrides = {}, series = partition) => evidence("computed", JSON.stringify({ computed_fact: true, metric: "count", entity: "test runs",
  group_by: "status", complete: true, partition: true, series, total: series.reduce((total, item) => total + item.value, 0), ...overrides }), {
  source_id: "live-project-project-aggregate-runs", source_kind: "live_project", source_ref_id: "project", title: "Test run counts by status"
});
const chart = (type, values = partition) => ({ recommended_type: type, structured_payload: { title: "A title from the provider",
  items: values.map(item => ({ ...item, evidence_ids: ["computed"] })) } });
const countClaim = claim("The run counts are available by status.", "computed");

test("a pie chart must bind the full native count partition with the exact label/value pairs", () => {
  const context = packet("Show a pie chart of Test Runs by status", [fact()]);
  const visual = build(context, [countClaim], chart("PIE_CHART"));
  assert.equal(visual.presentation.recommended_type, "PIE_CHART");
  assert.equal(visual.presentation.structured_payload.title, "Test run counts by status");
  const wrong = chart("PIE_CHART", [{ label: "passed", value: 2 }, { label: "failed", value: 8 }]);
  const corrected = build(context, [countClaim], wrong);
  assert.equal(corrected.grounding.presentation_rejected, true);
  assert.deepEqual(corrected.presentation.structured_payload.items, visual.presentation.structured_payload.items);

  const average = packet("Compare average Test Run duration by status as a pie chart", [fact({ metric: "average", unit: "milliseconds", partition: false })]);
  const fallback = build(average, [countClaim], chart("PIE_CHART"));
  assert.equal(fallback.grounding.presentation_rejected, true);
  assert.equal(fallback.presentation.recommended_type, "BAR_CHART");
  assert.equal(fallback.presentation.structured_payload.unit, "milliseconds");
});

test("context budgeting keeps full native series before excerpts and never admits partial calculations", () => {
  const series = [...partition, { label: "pending", value: 4 }, { label: "canceled", value: 1 }];
  const computed = fact({}, series);
  const passage = evidence("passage", "Run information. ".repeat(500));
  const context = packet("Show all Test Run statuses as a chart", [passage, computed], { max_context_tokens: 1100 });
  assert.equal(context.evidence[0].content, computed.content);
  assert.ok(context.limitations.budget_partial);
  const incompleteChart = build(context, [countClaim], chart("PIE_CHART"));
  assert.equal(incompleteChart.grounding.presentation_rejected, true);
  assert.equal(incompleteChart.presentation.structured_payload.items.length, 4);

  for (const partialHit of [
    fact({ context_window: { bounded: true } }),
    fact({ total: 15 }),
    { ...computed, visibility: { state: "PARTIAL" } }
  ]) {
    assert.equal(packet("Show a chart", [partialHit]).evidence.length, 0);
  }
  const tooSmall = packet("Show a chart", [computed], { max_context_tokens: 30 });
  assert.equal(tooSmall.evidence.length, 0);
  assert.equal(tooSmall.limitations.budget_partial, true);
});

test("missing average observations are shown as no samples in a full table", () => {
  const series = [...partition, { label: "pending", value: null, sample_count: 0 }];
  const context = packet("Chart average run duration by status", [fact({ metric: "average", partition: false }, series)]);
  const incomplete = build(context, [countClaim], chart("BAR_CHART"));
  assert.equal(incomplete.grounding.presentation_rejected, true);
  assert.equal(incomplete.presentation.recommended_type, "TABLE");
  assert.deepEqual(incomplete.presentation.structured_payload.rows[2].cells, { group: "pending", value: "No samples" });
});

test("an explicit data table is derived from typed evidence and copied as a single table", () => {
  const context = packet("Show Test Runs by status in a table", [fact()]);
  const answer = build(context, [countClaim]);
  assert.equal(answer.presentation.recommended_type, "TABLE");
  const output = contracts.applyAnswerContract({}, answer, context);
  assert.match(output.content, /\| Status \| Count \| Evidence \|/);
  assert.match(output.content, /\| passed \| 8 \| \[computed\] \|/);
  assert.doesNotMatch(output.content, /The run counts are available by status/);
});

test("an explicitly requested table can show one exact scalar metric with its unit", () => {
  const context = packet("Show average duration in a table", [fact({ metric: "average", series: undefined, value: 150, unit: "milliseconds" })]);
  const answer = build(context, [countClaim]);
  assert.equal(answer.presentation.recommended_type, "TABLE");
  assert.deepEqual(answer.presentation.structured_payload.rows[0].cells, { group: "Average duration", value: "150 milliseconds" });
});

test("a table can use a paraphrased summary but each typed row retains its record identity", () => {
  const rows = [{ title: "Checkout", status: "passed" }, { title: "Refund", status: "failed" }];
  const snapshot = JSON.stringify({ evidence_type: "authorized_record_projection", rows });
  const context = packet("Compare visible Test Runs", [evidence("runs", snapshot, { source_kind: "live_project" })]);
  const statement = claim("The visible page shows mixed outcomes.", "runs");
  const proposed = { recommended_type: "TABLE", structured_payload: {
    columns: [{ key: "title", label: "Title" }, { key: "status", label: "Status" }],
    rows: rows.map(cells => ({ cells: { ...cells }, evidence_ids: ["runs"] }))
  } };
  assert.deepEqual(build(context, [statement], proposed).presentation, proposed);
  proposed.structured_payload.rows[0].cells.status = "failed";
  assert.equal(build(context, [statement], proposed).grounding.presentation_rejected, true);
});

test("line charts require dated measurements in order and documents cannot impersonate typed facts", () => {
  const time = [{ label: "2026-10-10", value: 8 }, { label: "2026-10-12", value: 2 }];
  const context = packet("Show the dated trend as a line chart", [fact({}, time)]);
  const answer = build(context, [countClaim], chart("LINE_CHART", time));
  assert.equal(answer.presentation.recommended_type, "LINE_CHART");
  const reversed = build(context, [countClaim], chart("LINE_CHART", [...time].reverse()));
  assert.equal(reversed.grounding.presentation_rejected, true);
  assert.deepEqual(reversed.presentation, answer.presentation);
  const document = packet("Show a bar chart", [{ ...fact(), source_kind: "file" }]);
  assert.equal(build(document, [countClaim], chart("BAR_CHART")).presentation.recommended_type, "TEXT");
  const history = packet("Chart the daily Test Run count", [fact({ group_by: "day" }, time)]);
  assert.equal(build(history, [countClaim]).presentation.recommended_type, "LINE_CHART");
  const plain = packet("Summarize this distribution in plain text", [fact()]);
  assert.equal(build(plain, [countClaim], chart("PIE_CHART")).presentation.recommended_type, "TEXT");
});

test("a provider outage can still display a trusted native grouped calculation", () => {
  const context = packet("Show Test Runs by status in a pie chart", [fact()]);
  const outcome = { status: "provider_unavailable", safety: { computed_fact: true }, answer_structure: { supported_claims: [countClaim] } };
  const answer = contracts.buildAnswerContract({ contextPacket: context, outcome, trustDeterministic: true });
  assert.deepEqual(answer.citation_ids, ["computed"]);
  assert.equal(answer.grounding.verification.status, "deterministic");
  assert.equal(answer.presentation.recommended_type, "PIE_CHART");
  assert.deepEqual(contracts.buildAnswerContract({ contextPacket: context, outcome }).citation_ids, []);
});
