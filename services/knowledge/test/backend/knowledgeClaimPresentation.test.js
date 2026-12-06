const test = require("node:test");
const assert = require("node:assert/strict");
const { claimPresentation, claimsTable, splitSubject, formRequest } = require("../../backend/services/knowledgeClaimPresentation");

const claim = (statement, ids = ["E1"]) => ({ statement, evidence_ids: ids });

test("a request for a table is recognised in the words people use", () => {
  for (const question of ["what failed recently in tabular", "show it as a table", "tabulate the runs", "give me a tabular view"]) assert.equal(formRequest(question).table, true, question);
  assert.equal(formRequest("what is the table size limit").table, true, "a mention is enough: the chart path decides whether data supports it");
  assert.equal(formRequest("answer in plain text").plain, true);
});

test("claims that name a record lead a Item column; anything else stays one Finding column", () => {
  const named = claimsTable([claim("Run 'Nightly replay' failed with 2 failed results.", ["E1"]), claim("TC-12: has no linked story.", ["E2"])]);
  assert.deepEqual(named.structured_payload.columns.map(column => column.label), ["Item", "Finding"]);
  assert.deepEqual(named.structured_payload.rows.map(row => [row.cells.item, row.cells.finding, row.evidence_ids]),
    [["Nightly replay", "Failed with 2 failed results.", ["E1"]], ["TC-12", "Has no linked story.", ["E2"]]]);
  const mixed = claimsTable([claim("Run 'Nightly replay' failed."), claim("Coverage is low overall.")]);
  assert.deepEqual(mixed.structured_payload.columns.map(column => column.key), ["finding"]);
  assert.equal(mixed.structured_payload.rows[1].cells.finding, "Coverage is low overall.");
  assert.equal(splitSubject("Coverage is low."), null);
});

test("the form of an answer follows the request, then the kind of answer", () => {
  const claims = [claim("Open Stories."), claim("Select Create Story."), claim("Save it.")];
  const type = question => claimPresentation({ question, claims, current: "TEXT" })?.recommended_type;
  assert.equal(type("what failed in tabular form"), "TABLE");
  assert.equal(type("list the steps to create a story"), "BULLET_LIST");
  assert.equal(claimPresentation({ question: "list the steps to create a story", claims, current: "TEXT" }).structured_payload.ordered, true);
  assert.equal(claimPresentation({ question: "give me bullets", claims, current: "TEXT" }).structured_payload.ordered, undefined);
  assert.equal(claimPresentation({ question: "how do I create a story", claims, current: "TEXT", productGuide: true }).structured_payload.ordered, true);
  assert.equal(type("summarize"), "BULLET_LIST", "three findings become a list");
  assert.equal(claimPresentation({ question: "summarize", claims: claims.slice(0, 2), current: "TEXT" }), null, "two short findings stay prose");
  assert.equal(type("answer in plain text"), undefined);
  assert.equal(type("show a pie chart"), "BULLET_LIST", "a chart request nothing could draw still reads as a list, not a paragraph");
  assert.equal(claimPresentation({ question: "show a pie chart", claims, current: "PIE_CHART" }), null, "a chart the answer already earned stands");
  assert.equal(claimPresentation({ question: "in a table", claims, current: "BAR_CHART" }), null, "an earned visual stands");
  assert.equal(claimPresentation({ question: "in a table", claims: [], current: "TEXT" }), null);
});

test("a table of records is read from the cited record page, one row per record", () => {
  const { recordsTable } = require("../../backend/services/knowledgeClaimPresentation");
  const page = { evidence_id: "E1", source_kind: "live_project", content: JSON.stringify({ evidence_type: "authorized_record_projection", rows: [
    { id: "r1", name: "Replay A", status: "failed", created_at: "2026-12-04T10:00:00Z" },
    { id: "r2", name: "Replay B", status: "failed", created_at: "2026-12-04T11:00:00Z" }] }) };
  const oneClaim = [{ statement: "Five runs failed: Replay A and Replay B.", evidence_ids: ["E1"] }];
  const table = recordsTable({ question: "What failed recently, in tabular?", claims: oneClaim, evidence: [page], current: "TEXT" });
  assert.deepEqual(table.structured_payload.columns.map(column => column.label), ["Name", "Status", "Created at", "Id"]);
  assert.deepEqual(table.structured_payload.rows.map(row => row.cells.name), ["Replay A", "Replay B"]);
  assert.ok(table.structured_payload.rows.every(row => row.evidence_ids[0] === "E1"));
  assert.equal(recordsTable({ question: "What failed recently?", claims: oneClaim, evidence: [page], current: "TEXT" }), null, "only when a table was asked for");
  assert.equal(recordsTable({ question: "in a table", claims: oneClaim, evidence: [page], current: "TABLE" }), null, "a table the answer already earned stands");
  assert.equal(recordsTable({ question: "in a table", claims: [{ statement: "x", evidence_ids: ["E9"] }], evidence: [page], current: "TEXT" }), null, "the page must be cited");
  assert.equal(recordsTable({ question: "in a table", claims: oneClaim, evidence: [{ ...page, content: JSON.stringify({ evidence_type: "authorized_record_projection", rows: [{ name: "only" }] }) }], current: "TEXT" }), null, "one record is not a table");
});

test("a record table shows the readable ID instead of the internal UUID", () => {
  const { recordsTable } = require("../../backend/services/knowledgeClaimPresentation");
  const page = { evidence_id: "E1", source_kind: "live_project", content: JSON.stringify({ evidence_type: "authorized_record_projection", rows: [
    { id: "0b8c6f4e-1111-2222-3333-444455556666", display_id: "TC-12", title: "Refund is issued", automation_status: "not_automated" },
    { id: "9a7d5e3f-1111-2222-3333-444455556666", display_id: "TC-13", title: "Refund is denied", automation_status: "not_automated" }] }) };
  const table = recordsTable({ question: "List the test cases as a table", claims: [{ statement: "Two cases", evidence_ids: ["E1"] }], evidence: [page], current: "TEXT" });
  assert.deepEqual(table.structured_payload.columns.map(column => column.label), ["ID", "Title", "Automation status"]);
  assert.deepEqual(table.structured_payload.rows.map(row => row.cells.display_id), ["TC-12", "TC-13"]);
  assert.ok(table.structured_payload.rows.every(row => !("id" in row.cells)), "the UUID is not shown beside a readable ID");
});
