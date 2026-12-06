import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";


import ts from "typescript";
import * as helpers from "../../frontend/lib/knowledgeAnswer.ts";

const require = createRequire(new URL('../../../platform/frontend/package.json', import.meta.url));
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const transpile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const loadComponent = (file, imports = require) => {
  const output = {};
  new Function("require", "exports", transpile(readFileSync(new URL(file, import.meta.url), "utf8")))(imports, output);
  return output;
};
const formattedText = loadComponent("../../../platform/frontend/src/shared/components/FormattedText.tsx", path => path.endsWith(".css") ? {} : require(path));
const chartModel = loadComponent("../../frontend/lib/knowledgeChartModel.ts");
const chartExports = loadComponent("../../frontend/components/KnowledgeChart.tsx", path => path.endsWith(".css") ? {} : path === "../lib/knowledgeChartModel" ? chartModel : require(path));
const tableExports = loadComponent("../../frontend/components/KnowledgeTable.tsx", path => path === "../lib/knowledgeChartModel" ? chartModel
  : path === "./KnowledgeFormattedText" ? { knowledgeInlineText: formattedText.knowledgeInlineText } : require(path));
const componentExports = {};
const source = readFileSync(new URL("../../frontend/components/KnowledgeAnswer.tsx", import.meta.url), "utf8");
new Function("require", "exports", transpile(source))((path) => path === "../lib/knowledgeAnswer" ? helpers
  : path === "./KnowledgeFormattedText" ? { KnowledgeFormattedText: formattedText.FormattedText, knowledgeInlineText: formattedText.knowledgeInlineText }
    : path === "./KnowledgeChart" ? chartExports
    : path === "./KnowledgeTable" ? tableExports
    : require(path), componentExports);
const message = (overrides = {}) => ({ id: "message", role: "assistant", content: "Legacy content", citations: [{ id: "e1", title: "Permission design", uri: "https://example.test/source" }], context_packet: { contract_version: "1.0", packet_id: "packet", evidence: [{ id: "e1", evidence_id: "e1", title: "Permission design", uri: "https://example.test/source", freshness: { current: true }, visibility: { state: "FULL" } }], retrieval: { status: "COMPLETE" } }, answer_contract: { contract_type: "AnswerContract", contract_version: "1.0", status: "answered", summary: "The design changed.", claims: [{ claim_id: "c1", statement: "The source supports this statement.", classification: "SUPPORTED", evidence_ids: ["e1"] }], citation_ids: ["e1"], evidence_gaps: [], presentation: { recommended_type: "TEXT", structured_payload: {} }, limitations: { retrieval_status: "COMPLETE" }, ...overrides } });
const html = (input) => renderToStaticMarkup(createElement(componentExports.KnowledgeAnswer, { message: input, onEvidenceOpen() {} }));

test("validated claims render once with readable citations instead of the derived raw-ID summary", () => {
  const markup = html(message({ summary: "The source supports this statement. [K-e1]" }));
  assert.equal(markup.split("The source supports this statement.").length - 1, 1);
  assert.match(markup, /aria-label="Source 1/);
  assert.doesNotMatch(markup, /\[K-e1\]|knowledge-answer-summary/);
  const withoutClaims = html(message({ claims: [], summary: "No permitted evidence answers this question." }));
  assert.match(withoutClaims, /knowledge-answer-summary/);
  assert.match(withoutClaims, /No permitted evidence answers this question/);
});

test("prose flows in verified claim order and soft wraps report lines", () => {
  const claims = [{ claim_id: "c1", statement: "Three test runs passed.", evidence_ids: ["e1"] },
    { claim_id: "c2", statement: "The fourth run timed out.", evidence_ids: ["e1"] },
    { claim_id: "c3", statement: "The payment service may explain the timeout.", classification: "INTERPRETATION", evidence_ids: ["e1"] }];
  const grouped = message({ claims, answer: { paragraphs: [{ text: "Unverified injected paragraph", claim_ids: ["c1", "c2"] }, { text: "Unverified grouping text", claim_ids: ["c3"] }] } });
  assert.deepEqual(helpers.validateKnowledgeAnswer(grouped).proseGroups.map(group => group.map(claim => claim.id)), [["c1", "c2"], ["c3"]]);
  const markup = html(grouped);
  assert.match(markup, /<p>.*Three test runs passed.*The fourth run timed out.*?<\/p>/);
  assert.doesNotMatch(markup, /Unverified injected paragraph|Unverified grouping text/);
  assert.equal((markup.match(/aria-label="Source 1/g) || []).length, 3);
  const wrapped = renderToStaticMarkup(createElement(formattedText.FormattedText, { softWrap: true, text: "One readable\nparagraph.\n\n- Item one\n- Item two" }));
  assert.match(wrapped, /<p>One readable paragraph\.<\/p><ul><li>Item one<\/li><li>Item two<\/li><\/ul>/);
});

test("bullet answers are the primary body and never repeat their exact supporting claims", () => {
  const input = message({ claims: [{ statement: "Start with the refund tests.", evidence_ids: ["e1"] }], presentation: {
    recommended_type: "BULLET_LIST", structured_payload: { items: [{ text: "Start with the refund tests.", evidence_ids: ["e1"] }] }
  } });
  const markup = html(input);
  assert.match(markup, /<ul class="knowledge-answer-bullets"><li>Start with the refund tests/);
  assert.equal(markup.split("Start with the refund tests.").length - 1, 1);
  assert.doesNotMatch(markup, /Supporting details/);
  input.answer_contract.claims[0].classification = "INTERPRETATION";
  assert.match(html(input), /<li><strong class="knowledge-interpretation-label">Interpretation /);
  input.answer_contract.presentation.structured_payload.items[0].text = "Unverified extra bullet";
  assert.equal(helpers.validateKnowledgeAnswer(input).presentation.type, "TEXT");
  assert.doesNotMatch(html(input), /Unverified extra bullet/);
});

test("charts are finite, cited numeric data with an accessible table fallback", () => {
  const data = { title: "Issues by status", unit: "issues", items: [{ label: "Open", value: 3, evidence_ids: ["e1"] }, { label: "Closed", value: 1, evidence_ids: ["e1"] }] };
  for (const [type, kind] of [["BAR_CHART", "Bar"], ["LINE_CHART", "Line"], ["PIE_CHART", "Pie"]]) {
    const markup = html(message({ presentation: { recommended_type: type, structured_payload: data } }));
    assert.match(markup, new RegExp(`aria-label="${kind} chart: Issues by status"`));
    assert.match(markup, /<summary>View chart data<\/summary>/);
    assert.match(markup, /Value \(issues\)/);
    assert.match(markup, /<th scope="row">Open<\/th><td>3<\/td>/);
    assert.match(markup, /aria-label="Source 1/);
    assert.match(markup, /<summary>Supporting details<\/summary>/);
  }
  for (const patch of [{ value: "3" }, { value: Infinity }, { value: -1 }, { evidence_ids: ["outside-scope"] }]) {
    const presentation = { recommended_type: "PIE_CHART", structured_payload: { ...data, items: [{ ...data.items[0], ...patch }] } };
    assert.equal(helpers.validateKnowledgePresentation(presentation, new Set(["e1"])).type, "TEXT");
  }
  const zero = { recommended_type: "PIE_CHART", structured_payload: { items: [{ label: "None", value: 0, evidence_ids: ["e1"] }] } };
  assert.equal(helpers.validateKnowledgePresentation(zero, new Set(["e1"])).type, "TEXT");
});

test("a structured answer can lead with one cited interpretation without restating numeric groups", () => {
  const input = message({ claims: [
    { statement: "Three runs passed and one failed.", classification: "SUPPORTED", evidence_ids: ["e1"] },
    { statement: "Refund is the smaller group.", classification: "INTERPRETATION", evidence_ids: ["e1"] }
  ], presentation: { recommended_type: "PIE_CHART", structured_payload: { items: [{ label: "Passed", value: 3, evidence_ids: ["e1"] }, { label: "Failed", value: 1, evidence_ids: ["e1"] }] } } });
  const markup = html(input);
  assert.ok(markup.indexOf("Refund is the smaller group.") < markup.indexOf("<figure"));
  assert.ok(markup.indexOf("Three runs passed and one failed.") > markup.indexOf("<summary>Supporting details</summary>"));
  assert.equal(markup.split("Refund is the smaller group.").length - 1, 1);
});

test("product guidance has a Product guide label and retains one cited response", () => {
  const input = message();
  input.retrieval = { context_route: { query_category: "tool_help" } };
  const markup = html(input);
  assert.match(markup, /aria-label="Product guide"/);
  assert.match(markup, />Product guide</);
  assert.equal(markup.split("The source supports this statement.").length - 1, 1);
  assert.match(markup, /aria-label="Source 1/);
  assert.doesNotMatch(html(message()), />Product guide</);
});

test("saved processing stages render canonical events and legacy traces with status", () => {
  const traceExports = {};
  const traceSource = readFileSync(new URL("../../frontend/components/KnowledgeProcessingTrace.tsx", import.meta.url), "utf8");
  new Function("require", "exports", ts.transpileModule(traceSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText)(require, traceExports);
  const markup = renderToStaticMarkup(createElement(traceExports.KnowledgeProcessingTrace, { items: [
    { contract_type: "RetrievalEvent", contract_version: "1.0", stage: "VALIDATION", message: "Checked permitted evidence.", status: "COMPLETE" },
    { stage: "RETRIEVAL", message: "One source unavailable.", status: "PARTIAL" },
    { phase: "planning", label: "Planning the search", detail: "Reviewed source scope.", status: "complete" }
  ] }));
  for (const phrase of ["Validation", "Checked permitted evidence. · Complete", "Retrieval", "One source unavailable. · Partial", "Planning the search", "Reviewed source scope. · Complete"]) assert.ok(markup.includes(phrase), phrase);
  assert.match(markup, /class="is-complete"/);
  assert.match(markup, /class="is-partial"/);
});

test("claims cite only authorized evidence; unknown and hidden evidence are excluded", () => {
  const input = message({ claims: [{ statement: "Valid", evidence_ids: ["e1"] }, { statement: "Hidden information", evidence_ids: ["e2"] }] });
  const validated = helpers.validateKnowledgeAnswer(input);
  assert.deepEqual(validated.claims.map((claim) => claim.text), ["Valid"]);
  assert.match(validated.gaps[0], /omitted/);
  input.context_packet.evidence[0].visibility.state = "UNAVAILABLE";
  assert.equal(helpers.validateKnowledgeAnswer(input).claims.length, 0);
  assert.doesNotMatch(html(input), /Hidden information/);
});

test("interpretation is explicit and partial retrieval limits cannot disappear", () => {
  const markup = html(message({ claims: [{ statement: "Possible reason", classification: "INTERPRETATION", evidence_ids: ["e1"] }], limitations: { retrieval_status: "PARTIAL", authorization_partial: true, budget_partial: true, unavailable_sources: 2, stale_sources: ["e1"] } }));
  for (const phrase of ["Response", "Interpretation", "Evidence information", "outside your access", "time or context limit", "2 sources were unavailable", "may be out of date"]) assert.match(markup, new RegExp(phrase));
  assert.doesNotMatch(markup, /Partial evidence|Answer based on the authorized sources available for this turn/);
});

test("model-unavailable fallback retains validated evidence and disclosed partial coverage", () => {
  const input = message();
  input.grounding_status = "provider_unavailable";
  input.answer_contract.status = "provider_unavailable";
  assert.match(html(input), /The source supports this statement/);
  assert.match(html(input), /aria-label="Source 1/);
  input.answer_contract.limitations = { unavailable_sources: 1 };
  assert.equal(helpers.validateKnowledgeAnswer(input).partial, true);
  input.answer_contract.limitations = { retrieval_status: "partial" };
  assert.equal(helpers.validateKnowledgeAnswer(input).partial, true);
});

test("allowed tables render native semantic HTML and escape every model cell", () => {
  const markup = html(message({ presentation: { recommended_type: "TABLE", structured_payload: { columns: [{ key: "change", label: "Change" }], rows: [{ cells: { change: '<img src=x onerror="alert(1)">' }, evidence_ids: ["e1"] }] } } }));
  assert.match(markup, /<table>/);
  assert.match(markup, /scope="col"/);
  assert.match(markup, /&lt;img/);
  assert.doesNotMatch(markup, /<img/);
  assert.match(markup, /aria-label="Source 1/);
});

test("malformed presentation payloads and unknown references fall back to text", () => {
  for (const presentation of [{ recommended_type: "HTML", structured_payload: { html: "<script>bad()</script>" } }, { recommended_type: "TABLE", structured_payload: { columns: [{ key: "x", label: "X" }], rows: [{ cells: { x: "bad" }, evidence_ids: ["unknown"] }] } }, { recommended_type: "RELATIONSHIP_GRAPH", structured_payload: { nodes: [], edges: [{ source: "missing", target: "missing", evidence_ids: ["e1"] }] } }]) {
    assert.equal(helpers.validateKnowledgePresentation(presentation, new Set(["e1"])).type, "TEXT");
  }
});

test("malformed canonical answers cannot bypass the contract gate", () => {
  assert.equal(helpers.validateKnowledgeAnswer(message({ claims: "not an array" })), null);
  assert.equal(helpers.validateKnowledgeAnswer(message({ contract_version: "2.0" })), null);
  const mixed = helpers.validateKnowledgeAnswer(message({ claims: [null, { statement: "Malformed reference", evidence_ids: ["e1", 42] }] }));
  assert.equal(mixed.claims.length, 0);
});

test("timeline, comparison, metric and document results have bounded safe renderers", () => {
  const ids = ["e1"];
  const presentations = [
    { recommended_type: "TIMELINE", structured_payload: { items: [{ date: "2026-01-02", title: "Design reviewed", description: "Accepted", evidence_ids: ids }] } },
    { recommended_type: "COMPARISON", structured_payload: { columns: [{ key: "before", label: "Before" }], rows: [{ cells: { before: "Previous design" }, evidence_ids: ids }] } },
    { recommended_type: "METRIC", structured_payload: { items: [{ label: "Reviewed", value: "12", unit: "items", evidence_ids: ids }] } },
    { recommended_type: "DOCUMENT_RESULTS", structured_payload: { items: [{ evidence_id: "e1", title: "Forged title", url: "javascript:bad()" }] } }
  ];
  for (const presentation of presentations) {
    assert.equal(helpers.validateKnowledgePresentation(presentation, new Set(ids)).type, presentation.recommended_type);
    const markup = html(message({ presentation }));
    assert.doesNotMatch(markup, /javascript:|Forged title/);
  }
});

test("deep links allow only safe web/internal destinations and preserve evidence identity", () => {
  for (const uri of ["javascript:alert(1)", "data:text/html,bad", "//evil.test", "/\\evil.test", "file:///private"]) assert.equal(helpers.knowledgeCitationHref({ id: "e", uri }), "");
  assert.equal(helpers.knowledgeCitationHref({ id: "e", uri: "/knowledge-repo?source_id=one" }), "/knowledge-repo?source_id=one");
  assert.equal(helpers.knowledgeCitationLocation({ id: "e", location: { timestamp_start_ms: 802000 } }), "13:22");
  const input = message();
  input.citations[0].uri = "https://forged.test";
  assert.equal(helpers.validateKnowledgeAnswer(input).citations.get("e1").uri, "https://example.test/source");
});

test("relationship presentation requires the packet's exact directed typed witness, beyond valid citation IDs", () => {
  const input=message({presentation:{recommended_type:'RELATIONSHIP_GRAPH',structured_payload:{
    nodes:[{id:'source-a',label:'Checkout',type:'Story',evidence_ids:['e1']},{id:'source-b',label:'Refund',type:'Story',evidence_ids:['e2']}],
    edges:[{source:'source-a',target:'source-b',type:'DEPENDS_ON',evidence_ids:['e1']}]
  }}});
  input.context_packet.evidence[0].source_id='source-a';
  input.context_packet.evidence.push({id:'e2',evidence_id:'e2',source_id:'source-b',title:'Refund',visibility:{state:'FULL'}});
  const witness={source:'source-a',target:'source-b',type:'DEPENDS_ON',evidence_ids:['e1'],provenance_type:'SOURCE_EXPLICIT'};
  input.context_packet.relationships=[witness];
  assert.equal(helpers.validateKnowledgeAnswer(input).presentation.type,'RELATIONSHIP_GRAPH');
  for(const patch of [{source:'source-b',target:'source-a'},{type:'CAUSES'},{provenance_type:'LLM_CANDIDATE'},{evidence_ids:['hidden']}]){
    input.context_packet.relationships=[{...witness,...patch}];
    assert.equal(helpers.validateKnowledgeAnswer(input).presentation.type,'TEXT',JSON.stringify(patch));
  }
  input.context_packet.relationships=[];
  assert.equal(helpers.validateKnowledgeAnswer(input).presentation.type,'TEXT');
  input.context_packet.relationships=[witness];
  input.answer_contract.presentation.structured_payload.nodes[0].evidence_ids=['e2'];
  assert.equal(helpers.validateKnowledgeAnswer(input).presentation.type,'TEXT','A canonical node cannot borrow another source citation.');
});

test("context provenance exposes observed MCP delivery and retained task history without inferring model or execution success",()=>{
  const input=message();
  input.context_packet.evidence[0].document_id='doc-v1';
  input.context_packet.evidence[0].source_id='source-a';
  input.context_packet.retrieval.context_graph={status:'recorded',trace_id:'trace:one'};
  input.retrieval={context_transport:'mcp',intent_planning_model_used:true,context_graph_outcome:{status:'recorded',trace_id:'trace:one',event_id:'answer-event'}};
  const component={};
  const code=readFileSync(new URL('../../frontend/components/KnowledgeContextProvenance.tsx',import.meta.url),'utf8');
  new Function('require','exports',ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText)(id=>id==='../lib/knowledgeAnswer'?helpers:require(id),component);
  const markup=renderToStaticMarkup(createElement(component.KnowledgeContextProvenance,{message:input}));
  for(const phrase of ['Context for this answer','Model-assisted evidence plan','hellotest_context_build','1 document version','0 witnessed links','response outcome recorded','/knowledge?view=context&amp;trace_id=trace%3Aone','does not verify what reached the model or whether a proposed action ran'])assert.ok(markup.includes(phrase),phrase);
  input.retrieval.context_graph_outcome.trace_id='another-trace';
  assert.equal(helpers.knowledgeContextProvenance(input).outcomeRecorded,false,'A different task outcome cannot certify this context.');
  input.retrieval={};input.context_packet.retrieval.context_graph={status:'unavailable'};
  const unknown=helpers.knowledgeContextProvenance(input);
  assert.equal(unknown.contextHref,'');assert.equal(unknown.planning,'Not recorded');assert.equal(unknown.outcomeRecorded,false);
  assert.equal(unknown.memory,'Task context could not be recorded');
});

test('restored answers derive their status from the retained contract without needing transient response metadata',()=>{
  const input=message();
  assert.equal(input.grounding_status,undefined);
  assert.equal(helpers.knowledgeAnswerGrounding(input),'grounded');
  input.answer_contract.limitations={retrieval_status:'PARTIAL'};
  assert.equal(helpers.knowledgeAnswerGrounding(input),'partially_grounded');
  input.answer_contract.status='provider_unavailable';
  assert.equal(helpers.knowledgeAnswerGrounding(input),'provider_unavailable');
  input.answer_contract.status='refused';
  assert.equal(helpers.knowledgeAnswerGrounding(input),'refused');
  input.answer_contract.status='answered';input.answer_contract.claims=[];
  assert.equal(helpers.knowledgeAnswerGrounding(input),'insufficient_context');
});

const stacked = (items, extra = {}) => ({ recommended_type: "STACKED_BAR_CHART", structured_payload: { title: "Defects by status and severity", unit: "defects", items, ...extra } });
const stackItem = (label, ...segments) => ({ label, segments: segments.map(([name, value]) => ({ label: name, value })), evidence_ids: ["e1"] });

test("a stacked bar chart renders legend, totals and a data table, and is accepted only with finite cited segments", () => {
  const items = [stackItem("open", ["high", 3], ["low", 2]), stackItem("closed", ["high", 1], ["low", 4])];
  const markup = html(message({ presentation: stacked(items) }));
  assert.match(markup, /aria-label="Stacked bar chart: Defects by status and severity"/);
  assert.match(markup, /aria-label="Legend"/);
  assert.match(markup, /knowledge-chart-stacks/);
  assert.match(markup, /<th scope="col">Total<\/th>/);
  assert.match(markup, /<th scope="row">open<\/th><td>3<\/td><td>2<\/td><td>5<\/td>/);
  assert.match(markup, /Copy CSV/);
  assert.equal(helpers.validateKnowledgePresentation(stacked(items), new Set(["e1"])).type, "STACKED_BAR_CHART");
  for (const bad of [
    [stackItem("open", ["high", -1])], [stackItem("open", ["high", Infinity])], [stackItem("open", ["high", 0])], [{ ...stackItem("open", ["high", 1]), evidence_ids: ["outside"] }],
    [{ ...stackItem("open", ["high", 1]), segments: [] }], [], Array.from({ length: 31 }, (_, index) => stackItem(`c${index}`, ["x", 1]))
  ]) assert.equal(helpers.validateKnowledgePresentation(stacked(bad), new Set(["e1"])).type, "TEXT");
});

test("a dated stacked chart is drawn as columns along one baseline with a legend", () => {
  const days = ["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30"];
  const markup = html(message({ presentation: stacked(days.map((day, index) => stackItem(day, ["failed", index], ["passed", 5 + index]))) }));
  assert.match(markup, /<svg[^>]*class="knowledge-chart-svg"/);
  assert.equal(markup.split('class="knowledge-chart-segment"').length - 1, 7, "the zero-height failed segment of the first day is not drawn");
  assert.match(markup, /11-27/);
  assert.match(markup, /aria-label="Legend"/);
});

test("the donut folds a ninth group into Other for the picture while the table keeps every group", () => {
  const items = Array.from({ length: 10 }, (_, index) => ({ label: `Group ${index + 1}`, value: 10 - index, evidence_ids: ["e1"] }));
  const markup = html(message({ presentation: { recommended_type: "PIE_CHART", structured_payload: { title: "Share", items } } }));
  assert.match(markup, /knowledge-chart-donut/);
  assert.match(markup, /<span class="knowledge-chart-breakdown-label">Other<\/span>/);
  assert.equal(markup.split("<th scope=\"row\">Group").length - 1, 10);
});

test("chart arithmetic is exact: folding, axis maxima and spreadsheet-safe CSV", () => {
  const model = require("typescript").transpileModule(readFileSync(new URL("../../frontend/lib/knowledgeChartModel.ts", import.meta.url), "utf8"), { compilerOptions: { module: 1, target: 9 } }).outputText;
  const exports = {}; new Function("exports", model)(exports);
  const folded = exports.groupedSlices(Array.from({ length: 10 }, (_, index) => ({ label: `g${index}`, value: index + 1 })), 8);
  assert.equal(folded.length, 8);
  assert.deepEqual(folded.at(-1), { label: "Other", value: 1 + 2 + 3 }, "the three smallest groups are folded");
  assert.equal(folded.reduce((sum, slice) => sum + slice.value, 0), 55, "folding never changes the total");
  assert.deepEqual([exports.niceMax(0), exports.niceMax(7), exports.niceMax(13), exports.niceMax(180), exports.niceMax(1000)], [1, 10, 20, 200, 1000]);
  assert.equal(exports.csvFromRows([["a,b", "=SUM(1)", "-5", "say \"hi\""]]), '"a,b",\'=SUM(1),-5,"say ""hi"""');
  const columns = exports.stackedColumns([{ label: "a", segments: [{ label: "x", value: 1 }] }, { label: "b", segments: [{ label: "y", value: 2 }, { label: "x", value: 1 }] }]);
  assert.deepEqual(columns.segmentLabels, ["x", "y"]);
  assert.deepEqual(columns.categories[0].segments, [{ label: "x", value: 1 }, { label: "y", value: 0 }]);
  assert.equal(columns.maximum, 3);
});

test("answer tables align numbers, count rows and can be copied as CSV", () => {
  const presentation = { recommended_type: "TABLE", structured_payload: { columns: [{ key: "name", label: "Test case" }, { key: "steps", label: "Steps" }],
    rows: [{ cells: { name: "Login", steps: "4" }, evidence_ids: ["e1"] }, { cells: { name: "Logout", steps: "12" }, evidence_ids: ["e1"] }] } };
  const markup = html(message({ presentation }));
  assert.match(markup, /<th class="is-numeric" scope="col">Steps<\/th>/);
  assert.match(markup, /<td class="is-numeric">12<\/td>/);
  assert.doesNotMatch(markup, /<td class="is-numeric">Login/);
  assert.match(markup, /2 rows/);
  assert.match(markup, /Copy CSV/);
});

test("additional visuals for further calculations render after the primary one and invalid extras are dropped", () => {
  const pie = { recommended_type: "PIE_CHART", structured_payload: { title: "Runs by status", items: [{ label: "passed", value: 8, evidence_ids: ["e1"] }, { label: "failed", value: 2, evidence_ids: ["e1"] }] } };
  const bad = { recommended_type: "PIE_CHART", structured_payload: { items: [{ label: "x", value: 1, evidence_ids: ["outside"] }] } };
  const markup = html(message({ presentation: stacked([stackItem("open", ["high", 3]), stackItem("closed", ["low", 4])]), additional_presentations: [pie, bad] }));
  const first = markup.indexOf("Stacked bar chart: Defects by status and severity");
  const second = markup.indexOf("Pie chart: Runs by status");
  assert.ok(first > -1 && second > first, "primary visual first, then the additional one");
  assert.equal(markup.split("knowledge-answer-extra").length - 1, 1, "the unverifiable extra is not rendered");
  assert.equal(helpers.validateKnowledgeAnswer({ ...message(), answer_contract: { ...message().answer_contract } }).additionalPresentations.length, 0);
});

test("a table built from claims shows each claim once, as a row, and a numbered procedure renders as ordered steps", () => {
  const claims = [{ claim_id: "c1", statement: "Run 'Nightly replay' failed with 2 failed results.", classification: "INTERPRETATION", evidence_ids: ["e1"] },
    { claim_id: "c2", statement: "Run 'Smoke replay' failed with 1 failed result.", classification: "INTERPRETATION", evidence_ids: ["e1"] }];
  const table = html(message({ claims, presentation: { recommended_type: "TABLE", structured_payload: { columns: [{ key: "item", label: "Item" }, { key: "finding", label: "Finding" }],
    rows: [{ cells: { item: "Nightly replay", finding: "Failed with 2 failed results." }, evidence_ids: ["e1"] }, { cells: { item: "Smoke replay", finding: "Failed with 1 failed result." }, evidence_ids: ["e1"] }] } } }));
  assert.match(table, /<table/);
  assert.doesNotMatch(table, /Supporting details/, "the rows already show those claims");
  const steps = html(message({ claims: [{ claim_id: "c1", statement: "Open Stories.", evidence_ids: ["e1"] }, { claim_id: "c2", statement: "Select Create Story.", evidence_ids: ["e1"] }],
    presentation: { recommended_type: "BULLET_LIST", structured_payload: { ordered: true, items: [{ text: "Open Stories.", evidence_ids: ["e1"] }, { text: "Select Create Story.", evidence_ids: ["e1"] }] } } }));
  assert.match(steps, /<ol class="knowledge-answer-steps"><li>Open Stories\./);
  const interpreted = html(message({ claims: ["One.", "Two.", "Three."].map((statement, index) => ({ claim_id: `c${index}`, statement, classification: "INTERPRETATION", evidence_ids: ["e1"] })),
    presentation: { recommended_type: "BULLET_LIST", structured_payload: { items: ["One.", "Two.", "Three."].map(text => ({ text, evidence_ids: ["e1"] })) } } }));
  assert.equal((interpreted.match(/knowledge-interpretation-label/g) || []).length, 1, "a wholly interpreted list carries its label once");
});
