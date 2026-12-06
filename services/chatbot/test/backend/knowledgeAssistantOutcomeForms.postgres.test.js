const test = require("node:test");
const assert = require("node:assert/strict");
const { setupTurnFixture } = require("./turnFixture");

// The form of an answer follows what was asked: a product guide is a numbered procedure, a list of records is a
// table or list, an insight is the exact breakdown. Full turns on the real schema with a fake model.
// Run through scripts/checks/test-knowledge-retrieval-postgres.mjs.
test("answers take the form the question asks for", { skip: process.env.KNOWLEDGE_RETRIEVAL_POSTGRES_TEST !== "1", timeout: 240_000 }, async (t) => {
  const fx = await setupTurnFixture(t);
  const { assistant, db, user, calls, rag } = fx;
  const ask = async (message, clientTurnId, sessionId) => assistant.respond({ sessionId: sessionId || await fx.newSession(), message, user, clientTurnId });
  const packetOf = input => JSON.parse(input.messages[1].content).context_packet;

  await t.test("a product guide question is answered with the guide's own steps and no synthesis call", async () => {
    fx.reset();
    // A model that would paraphrase the guide must not be asked: the steps are quoted from the guide itself.
    fx.script.synthesize = () => { throw new Error("a clearly matching built-in guide is quoted, not paraphrased"); };
    const response = await ask("How do I create a story?", "guide-story");
    assert.equal(response.assistant_message.status, "answered");
    assert.equal(response.retrieval.context_route.query_category, "tool_help");
    assert.equal(response.retrieval.synthesis_shortcut, "verbatim_guide");
    assert.equal(fx.modelCalls("synthesize"), 0);
    const { presentation } = response.answer_contract;
    assert.equal(presentation.recommended_type, "BULLET_LIST");
    assert.equal(presentation.structured_payload.ordered, true, "a procedure is numbered");
    assert.equal(presentation.structured_payload.items.length, 8);
    assert.match(presentation.structured_payload.items[1].text, /Select Create Story/);
    assert.match(response.assistant_message.content, /^1\. Open Stories/m, "the copied and exported body keeps the numbers");
  });

  await t.test("a question that spans two guides still goes to the model, which can combine them", async () => {
    fx.reset();
    let combined = false;
    fx.script.synthesize = input => {
      const [first] = packetOf(input).evidence; combined = true;
      return { status: "answered", executive_summary: "Create the run, then log the defect.", citation_ids: [first.evidence_id],
        supported_claims: [{ statement: "Create the run, then log the defect.", citation_ids: [first.evidence_id] }] };
    };
    const response = await ask("How do I create a test run and report a defect from a failed result?", "guide-two");
    assert.equal(response.assistant_message.status, "answered");
    assert.ok(combined, `an ambiguous match is synthesised, not quoted: ${JSON.stringify({ shortcut: response.retrieval.synthesis_shortcut, route: response.retrieval.context_route?.query_category, calls: fx.calls.map(call => call.kind) })}`);
  });

  await t.test("a how-to held in the Knowledge Repository is retrieved and presented as steps", async () => {
    fx.reset();
    const id = "turn-source-team-guide", title = "Team guide: raising a release checklist";
    const content = `${title}\n\nTo raise a release checklist follow these steps. Open Releases from the left navigation. Select Add release and name the version. Link the Stories that ship in it. Review the checklist with the QA lead before approving.`;
    await db.prepare(`INSERT INTO ai_knowledge_sources(id,project_id,source_kind,title,extraction_status,required_permission,revision_token,metadata)
      VALUES (?,?,'text',?,'processing',NULL,'rev-guide','{}'::jsonb)`).run(id, fx.project, title);
    await db.prepare(`INSERT INTO ai_knowledge_security_bindings(id,project_id,source_id,principal_type,principal_id,effect,inherited)
      VALUES (?,?,?,'PROJECT',?,'ALLOW',TRUE)`).run(`${id}:project-read`, fx.project, id, fx.project);
    await rag._internals.persistDocument({ projectId: fx.project, content, embeddingRuntime: { configured: false },
      source: { id, project_id: fx.project, title, source_kind: "text", revision_token: "rev-guide", metadata: {}, required_permission: null } });
    fx.script.synthesize = input => {
      const doc = packetOf(input).evidence.find(item => /release checklist/i.test(item.content));
      assert.ok(doc, "the Knowledge Repository guide is in the evidence");
      const steps = ["Open Releases from the left navigation.", "Select Add release and name the version.", "Link the Stories that ship in it.", "Review the checklist with the QA lead before approving."];
      return { status: "answered", executive_summary: steps[0], citation_ids: [doc.evidence_id], supported_claims: steps.map(statement => ({ statement, citation_ids: [doc.evidence_id] })) };
    };
    const response = await ask("What are the steps to raise a release checklist?", "guide-repo");
    assert.equal(response.assistant_message.status, "answered");
    const { presentation } = response.answer_contract;
    assert.equal(presentation.recommended_type, "BULLET_LIST");
    assert.equal(presentation.structured_payload.ordered, true, "an explicit request for steps is numbered");
    assert.deepEqual(presentation.structured_payload.items.map(item => item.text.split(" ")[0]), ["Open", "Select", "Link", "Review"]);
  });

  await t.test("a request for records in tabular form becomes a table with one row per record", async () => {
    fx.reset();
    await db.query("INSERT INTO app_types(id,project_id,name,type) VALUES ('form-app','turn-project','Forms','web') ON CONFLICT DO NOTHING");
    for (const [id, name, status] of [["run-a", "Sprint 26.12.5 · Role and user full replay", "failed"], ["run-b", "Sprint 26.12.5 · Project draft independent replay", "failed"], ["run-c", "Nightly smoke", "passed"]]) {
      await db.query("INSERT INTO executions(id,project_id,app_type_id,name,status) VALUES ($1,'turn-project','form-app',$2,$3) ON CONFLICT DO NOTHING", [id, name, status]);
    }
    fx.script.plan = input => ({ ...fx.defaults.plan(input), intent_class: "investigation",
      read_tools: [{ name: "hellotest_database_query", arguments: { entity: "executions", fields: ["id", "name", "status"], filters: [{ field: "status", op: "eq", value: "failed" }], limit: 10 } }] });
    fx.script.synthesize = input => {
      const page = packetOf(input).evidence.find(item => item.content.includes('"authorized_record_projection"'));
      assert.ok(page, "the record page reached synthesis");
      const rows = JSON.parse(page.content).rows;
      return { status: "answered", executive_summary: `${rows.length} runs failed.`, citation_ids: [page.evidence_id],
        supported_claims: rows.map(row => ({ statement: `Run '${row.name}' has status ${row.status}.`, citation_ids: [page.evidence_id] })) };
    };
    const response = await ask("What failed recently and what evidence supports the answer in tabular", "forms-table");
    assert.equal(response.assistant_message.status, "answered");
    const { presentation } = response.answer_contract;
    assert.equal(presentation.recommended_type, "TABLE", JSON.stringify(response.answer_contract.grounding));
    // One row per record, with the record's own values, read from the cited record page.
    assert.deepEqual(presentation.structured_payload.columns.map(column => column.label), ["Name", "Status", "Id"]);
    assert.deepEqual(presentation.structured_payload.rows.map(row => row.cells.name).sort(), ["Sprint 26.12.5 · Project draft independent replay", "Sprint 26.12.5 · Role and user full replay"]);
    assert.ok(presentation.structured_payload.rows.every(row => row.evidence_ids.length >= 1 && row.cells.status === "failed"));
  });

  await t.test("several findings with no stated form become a scannable list, never a paragraph", async () => {
    fx.reset();
    fx.script.synthesize = input => {
      const [first] = packetOf(input).evidence;
      const statements = ["Checkout refunds are issued within five business days.", "Expired cards are rejected before payment is attempted.", "A rejected card keeps the basket intact."];
      return { status: "answered", executive_summary: statements[0], citation_ids: [first.evidence_id], supported_claims: statements.map(statement => ({ statement, citation_ids: [first.evidence_id] })) };
    };
    const response = await ask("What happens when a credit card is expired at checkout?", "forms-list");
    assert.equal(response.answer_contract.presentation.recommended_type, "BULLET_LIST");
    assert.equal(response.answer_contract.presentation.structured_payload.ordered, undefined);
  });

  await t.test("plain text is honoured when the user asks for it", async () => {
    fx.reset();
    fx.script.synthesize = input => {
      const [first] = packetOf(input).evidence;
      return { status: "answered", executive_summary: "One.", citation_ids: [first.evidence_id], supported_claims: ["One fact here.", "Two facts here.", "Three facts here."].map(statement => ({ statement, citation_ids: [first.evidence_id] })) };
    };
    const response = await ask("What happens when a credit card is expired at checkout? Answer in plain text.", "forms-plain");
    assert.equal(response.answer_contract.presentation.recommended_type, "TEXT");
  });

  await t.test("quality insights are exact breakdowns: defects, automation coverage and sprint health", async () => {
    fx.reset();
    await db.query("INSERT INTO requirement_iterations(id,project_id,name,display_id) VALUES ('sp-1','turn-project','Sprint A','SPR-1'),('sp-2','turn-project','Sprint B','SPR-2') ON CONFLICT DO NOTHING");
    const stories = [["s1", "sp-1", "done"], ["s2", "sp-1", "in_progress"], ["s3", "sp-2", "done"], ["s4", "sp-2", "todo"], ["s5", null, "todo"]];
    for (const [id, sprint, status] of stories) await db.query("INSERT INTO requirements(id,project_id,title,status,iteration_id) VALUES ($1,'turn-project',$2,$3,$4) ON CONFLICT DO NOTHING", [id, `Story ${id}`, status, sprint]);
    await db.query("INSERT INTO test_cases(id,app_type_id,title,status,automation_status) VALUES ('tc-auto','turn-app','Automated case','ready','ready'),('tc-manual','turn-app','Manual case','ready','not_automated') ON CONFLICT DO NOTHING");
    await db.query("INSERT INTO requirement_test_cases(requirement_id,test_case_id) VALUES ('s1','tc-auto'),('s2','tc-manual'),('s3','tc-auto') ON CONFLICT DO NOTHING");
    for (const [id, severity, status] of [["d1", "critical", "open"], ["d2", "major", "open"], ["d3", "major", "closed"], ["d4", "minor", "open"]]) {
      await db.query("INSERT INTO feedback(id,project_id,user_id,title,message,status,severity) VALUES ($1,'turn-project','turn-user',$2,'Seeded defect',$3,$4) ON CONFLICT DO NOTHING", [id, `Defect ${id}`, status, severity]);
    }
    const insight = async (question, readTools, turnId) => {
      fx.reset();
      fx.script.plan = input => ({ ...fx.defaults.plan(input), intent_class: "aggregate", read_tools: readTools });
      fx.script.synthesize = input => {
        const facts = packetOf(input).evidence.filter(item => item.content.includes('"computed_fact":true'));
        assert.ok(facts.length >= 1, "an exact computed fact reached synthesis");
        const [fact] = facts, parsed = JSON.parse(fact.content);
        const statement = `The ${parsed.entity} total ${parsed.total}.`;
        return { status: "answered", executive_summary: statement, citation_ids: facts.map(item => item.evidence_id),
          supported_claims: [{ statement, citation_ids: facts.map(item => item.evidence_id) }] };
      };
      const response = await ask(question, turnId);
      assert.equal(response.assistant_message.status, "answered", JSON.stringify(response.retrieval.read_tool_loop));
      return response.answer_contract;
    };
    const defects = await insight("Give me the defects breakdown by severity and status", [{ name: "hellotest_analytics_query", arguments: { entity: "defects", group_by: ["severity", "status"] } }], "insight-defects");
    assert.equal(defects.presentation.recommended_type, "STACKED_BAR_CHART");
    assert.equal(defects.presentation.structured_payload.items.reduce((sum, item) => sum + item.segments.reduce((total, segment) => total + segment.value, 0), 0), 4);

    const coverage = await insight("What is the automation coverage of the project?", [
      { name: "hellotest_analytics_query", arguments: { entity: "stories", group_by: ["automation_coverage"] } },
      { name: "hellotest_analytics_query", arguments: { entity: "test_cases", group_by: ["automation_status"] } }], "insight-coverage");
    const primary = coverage.presentation;
    assert.ok(["BAR_CHART", "PIE_CHART", "TABLE"].includes(primary.recommended_type), primary.recommended_type);
    const labels = (primary.structured_payload.items || primary.structured_payload.rows.map(row => ({ label: row.cells.group }))).map(item => item.label);
    assert.deepEqual(labels.sort(), ["automated", "manual only", "no test cases"]);
    const values = Object.fromEntries(primary.structured_payload.items.map(item => [item.label, item.value]));
    assert.deepEqual(values, { automated: 2, "manual only": 1, "no test cases": 2 });
    assert.ok((coverage.additional_presentations || []).length >= 1, "the test case automation status is its own exact visual");

    const sprint = await insight("How healthy is each sprint? Show it as a stacked chart", [{ name: "hellotest_analytics_query", arguments: { entity: "stories", group_by: ["sprint", "status"] } }], "insight-sprint");
    assert.equal(sprint.presentation.recommended_type, "STACKED_BAR_CHART");
    const bySprint = Object.fromEntries(sprint.presentation.structured_payload.items.map(item => [item.label, item.segments.filter(segment => segment.value).map(segment => `${segment.label}:${segment.value}`).sort()]));
    assert.deepEqual(bySprint["sprint a"], ["done:1", "in_progress:1"]);
    assert.deepEqual(bySprint["sprint b"], ["done:1", "todo:1"]);
    assert.deepEqual(bySprint["No sprint set"] || bySprint["no sprint set"], ["todo:1"]);
  });
});
