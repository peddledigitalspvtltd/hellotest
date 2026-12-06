# @hellotest/chatbot

Ask HelloTest, conversation planning, retrieval orchestration, progress and cited answers.

- `frontend/`: screens, components, hooks and the owning API client. `entry.ts` exposes lazy release views.
- `backend/`: API routes, use cases and owning workers. `server.cjs` starts this profile through the shared runtime.
- `test/`: focused backend, frontend and browser checks where available.
- `package.json`: explicit npm exports/code dependencies and `hellotest` product prerequisites/feature ownership.
- `dist/ui/`: generated UI manifest and assets; never commit these files.

From the repository root:

```sh
npm run dev --workspace @hellotest/chatbot
npm run dev:api --workspace @hellotest/chatbot
npm test --workspace @hellotest/chatbot
npm run build --workspace @hellotest/chatbot
```

Run `npm run setup` first. Development uses the shared shell; the API requires configured foundation infrastructure. Cross-owner imports use declared `@hellotest/...` exports. This private workspace still depends on repository runtime adapters and the shared schema.

Read [CONTRIBUTING](../../CONTRIBUTING.md) for setup/debugging and [capability packaging](../../docs/architecture/capability-packaging.md) for selection, flags, permissions and release compatibility.

### Answer delivery

The authenticated POST stream reports `RetrievalEvent` progress while the service searches, generates and validates its structured answer. After source access is rechecked and the answer is persisted, it sends one authoritative `result` containing the complete answer, citations and evidence contract. The browser displays that response at once. Progress remains visible while the answer is prepared. Older servers that emit verified `AnswerDelta` frames remain compatible: the consumer validates their ordering and exact final text, while the UI waits for the terminal result.

Synthesis uses the original question and the combined authorized evidence. The
answer can use prose, bullets, a table, a metric or a chart. Chart points are
checked against computed project facts. A pie chart requires a complete set of
non-overlapping groups, and a line chart requires ordered dates. Supporting
claims and source details are available from the same answer.

Supported counts, comparisons, breakdowns and average durations are computed
from permission-checked project or application records. Exact calculations
skip model planning and generation. Bounded MCP record pages supply supporting
evidence for reasoning, and carry explicit page and sample metadata.

Stop cancels the connection and active work. Retry and pending checks retain the original `client_turn_id`, source filters, reviewed context and model. If delivery was interrupted after persistence, the same-turn retry retrieves and reauthorizes the saved answer. A draft can be written during generation; it is never submitted automatically. Scrolling to earlier evidence suspends automatic scrolling until Latest answer is selected.

Recovery checks remain attached for up to 150 seconds, with a bounded number of requests, so a running two-minute turn can finish. Both JSON and streaming message routes propagate client disconnects to retrieval and synthesis. The public MCP context contract accepts the chatbot's complete 8,000-character question.

Smart Context narrows explicit source IDs and source kinds. Disjoint selections return an actionable validation error; they never broaden the evidence scope. Collection, application, historical-date and evidence filters remain in force, and retrieved source permissions are rechecked before an answer is shown.

Product usage questions retrieve versioned product documentation and display a **Product guide** with prerequisites, navigation, ordered steps, expected results and documented limitations. Possessives or navigation to failed records do not by themselves trigger project analysis. Current project facts, summaries, insights and mixed questions retrieve authorized current records and supporting Knowledge evidence through the same MCP context backplane. A model retrieval plan cannot expand a pure usage question into native project reads or override explicit source selections.

The host's optional intent model proposes evidence needs before calling the
typed `hellotest_context_build` tool. Planning, actual retrieval operations and
answer calls share the turn's original tool-call budget; small budgets preserve
retrieval and synthesis by skipping optional model planning. The MCP server
enforces project/source scope and assembles the permitted evidence rather than
starting another unbounded model loop.

**How this answer was built** shows the observed planner mode, MCP delivery,
retained evidence and document-version counts, witnessed Knowledge links and
the recorded task context. Its Context Graph link opens the exact retained
trace under current authorization. The assistant's persisted outcome receipt
survives history reload and same-turn replay; a concurrent losing turn cannot
attach its packet to a different saved reply. Recording an answer does not
approve a proposed action or establish that automation executed successfully.
Relationship presentations require exact directed, typed packet witnesses and
canonical endpoints, in addition to visible citations.

### Complex requests, exact analytics and visual answers

The intent model decomposes a request into the facts each part needs and chooses
the narrowest read tool for each. Counts, totals, shares, distributions,
comparisons and trends use `hellotest_analytics_query`: it computes complete
groups from fixed, permission-checked projections (up to two dimensions, exact
filters, an optional trailing window of complete UTC days) instead of paging
records, so a total is never inferred from a sample. A near-miss filter value
returns the project's valid values and the continuation planner corrects the
call. Calls are confined to the selected application, share the turn's
tool-call budget and are audited at the MCP boundary like every other read.
`hellotest_database_query` is for listing individual records; its receipts hold
up to 25 rows so a "list the ..." request can be a useful table.

Model-directed reads and plan-informed refinement must finish with at least 35
seconds (plus the 12-second finalization reserve) left in the turn, so a slow
read cannot leave synthesis with only a few seconds. If synthesis still fails,
the exact calculations are rendered deterministically as a table or chart. A
calculation answers a turn by itself only when it was the whole plan; when
other records were also read, the answer is narrated from the combined
evidence.

Answers choose among text, bullets, tables, metrics, bar, line, pie (shown as a
donut; a ninth group folds into "Other" in the picture, never in the data),
and **stacked bar** charts. A count split by two dimensions is a stacked bar
(dated categories become columns for a trend) or a status-by-priority grid with
totals. Every category, segment and value must equal the native calculation, so
a model cannot draw a chart the data does not support. A request that cites
several calculations shows one exact visual for each (`additional_presentations`,
up to three). Every table and chart can be copied as CSV, and copied or
exported answers carry each visual as text. Percentages are accepted in claims
only when they are exact shares of a complete count partition.

### Choosing the form of an answer

The route decides what kind of answer a question gets (`context_route.query_category`): `tool_help` is a product
guide, `project_facts` and `project_analysis` are project insights, `mixed` is both.

- **Product guide.** Procedures live in the product catalog as `how_to` sections written as numbered steps
  (`knowledgeProductCatalog.service.js`: create a Story, a Test Case, a Run, a Defect, build automation). They rank
  by the task wording and are cited like any other evidence. A guide held in the Knowledge Repository is retrieved
  the same way. The model writes one claim per step and the application numbers them, so the answer is an ordered
  list (`BULLET_LIST` with `ordered: true`) that copies and exports as `1. 2. 3.`.
- **Records.** A request for a table, or for what failed, which stories are uncovered and similar, is answered with
  one claim per record. A model-proposed table is only accepted when every cell is a verbatim quote of its evidence,
  which a summary never is, so the application also builds the table from the claims that already passed grounding
  (`knowledgeClaimPresentation.js`): an `Item` column when every claim leads with a quoted name or display id, a
  `Finding` column otherwise, and each row cites its claim's evidence. Table detection accepts "tabular" and
  "tabulate" as well as "table".
- **Quoted guides.** When one how-to guide clearly answers a single-action question (relevance at least 0.85 and a
  0.2 lead over the next guide), the answer is that guide's own steps, quoted without a model call
  (`assistant/guideAnswer.js`, `retrieval.synthesis_shortcut = "verbatim_guide"`). Questions with two actions
  ("create a run and report a defect") or about prerequisites ("what do I need before ...") go to the model, which
  can combine guides. Guide routing (`tool_help`) searches the built-in catalogue and Knowledge Repository text.
- **Record pages.** When the question asks for a table and the answer cites an authorized record page of two or more
  records, the table is read from that page: one row per record, with the record's own `name`, `status` and other
  values, each row citing the page (`recordsTable`). This holds even when the model summarised the records in one
  claim.
- **Read recipes.** Planner models sometimes answer an insight question with no read tools. For Sprint health,
  per-day trends, automation coverage, not-automated test cases and failed runs, `assistant/readRecipes.js`
  supplies the typed read-only calls, used only when the planner proposed none
  (`retrieval.read_recipe`).
- **Out of scope.** Entertainment requests (jokes, poems, riddles) with no project vocabulary are refused before
  the planner runs, so no model call is spent on them. A chart request that no exact calculation can draw falls back
  to a list of the grounded claims rather than a paragraph.
- **Insights.** Exact counts, shares, distributions and trends come from the analytics tool, never from sampled
  records. Beyond status, severity and priority it groups Stories by `sprint`, `coverage` (any linked Test Case) and
  `automation_coverage` (a linked case that is automation ready, manual only, or none), and Test Cases by
  `traceability`. Defect breakdown, automation coverage and Sprint health are ordinary calls of that tool.
- **Default.** Three or more findings become a list instead of a paragraph. "In plain text" and "without a table"
  are honoured. Wholly interpreted lists carry one "Interpretation" label instead of one per line.
