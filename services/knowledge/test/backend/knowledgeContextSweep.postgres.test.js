const test = require("node:test");
const assert = require("node:assert/strict");

// Real PostgreSQL and the real pipeline end to end: the sweep finds records no event ever queued, the outbox worker indexes
// them under the Knowledge service principal, graph projection links them, and the overview reports only what the caller may
// read. Run through scripts/checks/test-knowledge-retrieval-postgres.mjs, which supplies a disposable database.
test("the context sweep indexes every record kind, converges, links automation and the overview respects permissions", {
  skip: process.env.KNOWLEDGE_RETRIEVAL_POSTGRES_TEST !== "1", timeout: 240_000
}, async (t) => {
  assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/agent_verify_knowledge_retrieval_[0-9]+$/);
  const db = require("../../../platform/backend/src/db");
  const obsDb = require("../../../platform/backend/src/obsDb");
  await require("../../../platform/backend/src/migrate").migrate();
  const rag = require("../../backend/services/knowledgeRag.service");
  const graph = require("../../backend/services/knowledgeGraph.service");
  const refresh = require("../../backend/services/knowledgeRefresh.service");
  t.after(async () => { await Promise.allSettled([db.close(), obsDb.close()]); });

  const all = ["project.view", "app_type.view", "knowledge.view", "requirement.view", "testcase.view", "run.view", "feedback.view", "knowledge.manage"];
  await db.query("INSERT INTO roles(id,name) VALUES ('s-role','Sweep full'),('s-role-limited','Sweep limited')");
  for (const [role, codes] of [["s-role", all], ["s-role-limited", all.filter((code) => !["requirement.view", "run.view"].includes(code))]])
    await db.query("INSERT INTO role_permissions(role_id,permission_id) SELECT $1,id FROM permissions WHERE code IN (SELECT jsonb_array_elements_text($2::jsonb))", [role, codes]);
  await db.query(`INSERT INTO users(id,email,password_hash,name,default_role_id) VALUES
    ('s-user','s-user@example.test','x','Full','s-role'),('s-limited','s-limited@example.test','x','Limited','s-role-limited')`);
  await db.query("INSERT INTO projects(id,name,visibility,created_by) VALUES ('sp','Sweep project','private','s-user')");
  await db.query("INSERT INTO project_members(id,project_id,user_id,role_id) VALUES ('s-m1','sp','s-user','s-role'),('s-m2','sp','s-limited','s-role-limited')");
  await db.query("INSERT INTO app_types(id,project_id,name,type) VALUES ('s-app','sp','Web','web')");

  // Native records whose change events are then lost (records that predate the triggers, a restore, a bulk import). Nothing
  // queues them any more; only the sweep can.
  await db.query("INSERT INTO requirements(id,project_id,title,display_id) VALUES ('s-story','sp','Checkout refunds','STORY-1')");
  await db.query("INSERT INTO test_cases(id,app_type_id,title,display_id,requirement_id,automation_status,test_case_type) VALUES ('s-manual','s-app','Refund is issued','TC-1','s-story','not_automated','regression')");
  await db.query("INSERT INTO test_cases(id,app_type_id,title,display_id,automation_status,test_case_type) VALUES ('s-auto','s-app','Refund is issued (automation)','AT-1','ready','regression')");
  await db.query("INSERT INTO automation_case_links(automation_test_case_id,manual_test_case_id,is_primary) VALUES ('s-auto','s-manual',TRUE)");
  await db.query("INSERT INTO requirement_test_cases(requirement_id,test_case_id) VALUES ('s-story','s-manual')");
  await db.query("INSERT INTO feedback(id,project_id,user_id,title,message,display_id,linked_test_case_ids,linked_requirement_ids) VALUES ('s-bug','sp','s-user','Refund fails','Refund fails for expired cards','BUG-1','[\"s-manual\"]'::jsonb,'[\"s-story\"]'::jsonb)");
  await db.query("INSERT INTO executions(id,project_id,name,status) VALUES ('s-run','sp','Nightly regression','failed')");
  await db.query("INSERT INTO execution_results(id,execution_id,test_case_id,app_type_id,status) VALUES ('s-result','s-run','s-manual','s-app','failed')");
  await db.query("INSERT INTO test_suites(id,app_type_id,name,display_id) VALUES ('s-suite','s-app','Refund suite','TS-1')");
  await db.query("INSERT INTO suite_test_cases(suite_id,test_case_id) VALUES ('s-suite','s-manual')");
  await db.query("INSERT INTO test_case_modules(id,app_type_id,name,display_id) VALUES ('s-module','s-app','Payments module','TM-1')");
  await db.query("INSERT INTO requirement_releases(id,project_id,name,fix_version,display_id) VALUES ('s-release','sp','Release 1','1.0','REL-1')");
  await db.query("INSERT INTO requirement_iterations(id,project_id,name,display_id) VALUES ('s-sprint','sp','Sprint 1','SPR-1')");
  const loseEvents = () => db.query("DELETE FROM ai_knowledge_native_outbox WHERE project_id = 'sp'");
  await loseEvents();
  assert.equal(Number((await db.prepare("SELECT COUNT(*)::INTEGER AS n FROM ai_knowledge_native_outbox WHERE project_id = 'sp'").get()).n), 0, "no change event exists for these records");

  const drain = async () => {
    let indexed = 0;
    for (let round = 0; round < 40; round += 1) {
      const result = await rag.processNativeChangeOutbox({ limit: 12 });
      if (!result.processed) break;
      indexed += result.processed;
    }
    for (let round = 0; round < 40; round += 1) if (!(await graph.processBackfill({ limit: 20 })).processed) break;
    return indexed;
  };
  const sweep = async () => {
    // One sweep cycle for the project: batches run until the cursor resets.
    await db.prepare("UPDATE ai_knowledge_refresh SET next_at = CURRENT_TIMESTAMP, cursor = '', status = 'queued', last_result = '{}'::jsonb WHERE project_id = 'sp'").run();
    for (let round = 0; round < 50; round += 1) {
      const result = await refresh.processDue();
      if (!result) break;
      if (result.project_id === "sp" && !result.more) return result;
      await db.prepare("UPDATE ai_knowledge_refresh SET next_at = CURRENT_TIMESTAMP WHERE project_id = 'sp'").run();
    }
    throw new Error("The sweep did not finish.");
  };

  await t.test("every project has an automatic 30 minute schedule without anyone opting in", async () => {
    await refresh.ensureSchedules({ force: true });
    const row = await db.prepare("SELECT enabled, interval_ms FROM ai_knowledge_refresh WHERE project_id = 'sp'").get();
    assert.deepEqual({ enabled: row.enabled, interval_ms: Number(row.interval_ms) }, { enabled: true, interval_ms: 30 * 60 * 1000 });
  });

  await t.test("the sweep queues all nine record kinds, including ones no event ever queued", async () => {
    const result = await sweep();
    assert.equal(result.scanned, 10);
    assert.equal(result.missing, 10);
    assert.equal(result.queued, 10);
    for (const kind of ["requirement", "test_case", "bug", "execution", "execution_result", "test_suite", "test_module", "release", "sprint"])
      assert.ok(result.by_kind[kind]?.scanned >= 1, `${kind} was scanned`);
    assert.equal(result.by_kind.test_case.scanned, 2);
  });

  await t.test("the outbox worker indexes them, and a second sweep finds nothing left to do", async () => {
    assert.equal(await drain(), 10);
    const second = await sweep();
    assert.equal(second.unchanged, 10);
    assert.equal(second.queued, 0);
    assert.equal(second.missing + second.stale + second.repaired, 0);
  });

  await t.test("a changed record is found by its fingerprint even though no change event was queued", async () => {
    await db.query("UPDATE test_cases SET title = 'Refund is issued within a day' WHERE id = 's-manual'");
    await loseEvents();
    const result = await sweep();
    assert.equal(result.stale, 1);
    assert.equal(result.queued, 1);
    assert.equal(await drain(), 1);
    const indexed = await db.prepare("SELECT title FROM ai_knowledge_sources WHERE source_kind = 'test_case' AND source_ref_id = 's-manual'").get();
    assert.equal(indexed.title, "Refund is issued within a day");
  });

  await t.test("automation is part of the indexed fact and of the graph", async () => {
    const manual = await db.prepare("SELECT d.content FROM ai_knowledge_chunks d JOIN ai_knowledge_sources s ON s.id = d.source_id WHERE s.source_ref_id = 's-manual' AND d.content LIKE '%Automation status%'").get();
    assert.match(manual.content, /Automation status: not automated/);
    assert.match(manual.content, /Test type: regression/);
    const edge = await db.prepare(`SELECT edges.status, origin.entity_key AS source_ref, target.entity_key AS target_ref FROM ai_knowledge_graph_edges edges
      JOIN ai_knowledge_graph_nodes origin ON origin.id = edges.source_node_id JOIN ai_knowledge_graph_nodes target ON target.id = edges.target_node_id
      WHERE edges.relation_type = 'AUTOMATES'`).get();
    assert.deepEqual({ ...edge }, { status: "ACTIVE", source_ref: "s-auto", target_ref: "s-manual" }, "the automation case points at the manual case it automates");
  });

  await t.test("a deleted record is never retried; the run it belonged to is refreshed and the orphan is archived", async () => {
    await db.query("DELETE FROM execution_results WHERE id = 's-result'");
    await loseEvents();
    const result = await sweep();
    assert.equal(result.scanned, 9, "the deleted result is no longer part of the project");
    assert.equal(result.stale, 1, "the run's result summary changed, so the run is re-indexed");
    assert.equal(result.by_kind.execution.queued, 1);
    assert.equal(await drain(), 1);
    const archived = await require("../../backend/services/knowledgeSourceLifecycle.service").archiveMissingApplicationSources({ limit: 100 });
    assert.equal(archived.archived, 1);
    assert.equal((await db.prepare("SELECT extraction_status FROM ai_knowledge_sources WHERE source_ref_id = 's-result'").get()).extraction_status, "archived");
    const settled = await sweep();
    assert.equal(settled.queued, 0, "and the project converges again");
  });

  await t.test("the overview counts and lists only what the caller may read", async () => {
    const full = await graph.overview({ projectId: "sp", user: { id: "s-user" } });
    const kinds = Object.fromEntries(full.records.map((item) => [item.kind, item.count]));
    assert.equal(kinds.requirement, 1);
    assert.equal(kinds.test_case, 2);
    assert.ok(full.relationships.some((item) => item.type === "AUTOMATES" && item.count === 1));
    assert.ok(full.relationships.some((item) => item.type === "TESTS"));
    assert.ok(full.hubs.some((hub) => hub.kind === "requirement" && hub.connections >= 1), "the Story is offered as a starting point");
    assert.equal(full.refresh.enabled, true);
    assert.equal(full.limitations.visible_records_only, true);

    // Without Story and Run access the same project shows neither their counts nor any link that touches them.
    const limited = await graph.overview({ projectId: "sp", user: { id: "s-limited" } });
    const limitedKinds = Object.fromEntries(limited.records.map((item) => [item.kind, item.count]));
    assert.equal(limitedKinds.requirement, undefined);
    assert.equal(limitedKinds.execution, undefined);
    assert.equal(limitedKinds.test_case, 2);
    assert.ok(!limited.relationships.some((item) => item.type === "TESTS"), "a Story link is hidden along with the Story");
    assert.ok(!limited.hubs.some((hub) => hub.kind === "requirement" || hub.kind === "execution"));
    assert.ok(limited.total_records < full.total_records);
  });
});
