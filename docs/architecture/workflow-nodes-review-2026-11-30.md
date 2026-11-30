# Workflow engine and node review — measured against n8n and against each node's own intent

Date: 30 November 2026. Reviewer stance: expert workflow-automation (n8n-class) product architect.
Scope: the whole workflow runtime and all 24 node kinds in `services/agentic`: registry, scheduling, loops, merge, conditions, data operations, error handling, retries, parallelism, input/output chaining, canvas, inspector and outcome views.
Companion document: [sprint-automator-and-automation-conversion-review-2026-11-30.md](sprint-automator-and-automation-conversion-review-2026-11-30.md) (the default Sprint Automator workflow, intent accuracy, and manual-case → automation conversion, component by component).
Builds on, does not repeat: [agents-workflow-automation-product-review-2026-11-24.md](../reviews/agents-workflow-automation-product-review-2026-11-24.md) (W1–W8), [automation-agents-review-2026-11-28.md](automation-agents-review-2026-11-28.md), [agent-runtime-contracts.md](agent-runtime-contracts.md). Where a 24 Nov finding is now closed or still open, this document says so.

## 0. Evidence and limits

| Class | Meaning |
|---|---|
| **V-code** | Read in source at the cited path. |
| **V-doc** | Taken from the 24 Nov review's live observations (33 + 9 saved runs); not re-measured today. |
| **Inferred** | Follows from code; not run. Marked "(inferred)". |

No workflow was started, no model was called, and nothing was changed. All counts of runs and durations are from the 24 Nov live observations. The working tree contains another agent's uncommitted chatbot edits; they are outside this scope. Items I could not settle from code are listed in section 11.

## 1. Verdict

The runtime is **safer and more rigorous than most workflow engines** (revision-pinned lineage, receipt journal, bounded budgets, uncertain-effect handling, typed failure guides) and **much narrower than the n8n model it borrows from**. It is a *review pipeline runner* for one product flow, dressed in a general workflow canvas.

Three conclusions:

1. **Several node names promise more than the node does.** `API Agent` has no AI (it is the HTTP node under another name). `Read web page over HTTP` is a copy of the HTTP node with GET forced. `Run evidence` does a knowledge-index search, not a runs query. `Output` publishes nowhere. `Error handler` takes no recovery action. `Specialist review` and `Workspace specialist` are one executor. (N-2, N-3, N-5, N-8, N-27, N-33)
2. **The data model cannot express ordinary workflow logic.** There is no expression language, no item-level execution across the graph, no code/Set/Summarize/Date nodes, no sub-workflow, no human approval and no wait-for-event. Authors reach for JSON strings and path text. (E-1, E-6, E-7, E-11, E-13)
3. **Failure and parallel semantics are fail-fast and coarse.** Any failure in a parallel batch aborts its siblings; loop bodies and loop items are always sequential; provider blips stop a whole loop; native tasks cannot retry; a failed or skipped merge input silently becomes an empty list. (E-2, E-3, E-4)

### Scorecard (1 weak – 5 strong; reviewer judgement from the evidence)

| Aspect | Score | Reason |
|---|---|---|
| Node intent honesty (name = behaviour) | 2.5 | 6 of 24 kinds over-promise or duplicate another. |
| Input/output chaining | 3 | Typed handoff inside the native Story pipeline is excellent; elsewhere data is an untyped `data` blob addressed by path. |
| Conditions and routing | 3 | Multi-condition AND/OR and 8-way Switch exist; no expressions, no else-if, JSON-text comparison values. |
| Loops | 3.5 | Bounded, nested, budgeted, resumable inside Temporal; sequential only; item failure policy only for validation failures. |
| Parallel processing | 2 | Opt-in, default 1, max 8; native, loop, MCP, HTTP-write and quality nodes are always exclusive; fail-fast aborts siblings. |
| Merge | 3 | Seven real modes incl. join semantics; wait-all only; failed branch silently empty. |
| Error handling and retries | 2.5 | Typed guides for 22 codes (24 Nov W1 largely closed); handler passive; retries only on specialist nodes and GET/HEAD. |
| Outcome view | 3.5 | Per-node data/JSON/table, model calls, failure cards, snapshots; no run diff, no per-item matrix, no cost/time rollup. |
| Canvas/layout ergonomics | 3.5 | Undo/redo, node search, step search, insert-on-edge, template preview; no minimap, no multi-select/copy-paste, no sticky notes (verify). |
| Authoring accessibility for non-developers | 2 | JSON text everywhere (match fields, routes, mappings, conditions values, trigger input). |

## 2. How the engine actually works (verified)

| Topic | Behaviour | Source |
|---|---|---|
| Graph | DAG; the only repetition is the explicit loop return port (`continue`). Max 100 nodes, 300 connections, unique node IDs ≤ 160 chars. | [agenticWorkflowGraph.js](../../services/platform/backend/src/utils/agenticWorkflowGraph.js) |
| Ready rule | A node runs when **every** incoming edge's source is terminal (`completed`, `skipped` or `failed`). | [workflowScheduling.js](../../services/agentic/backend/workflows/workflowScheduling.js) `readyBatch` |
| Edge selection | `condition` selects by `matched`; `switch` by non-empty route; loop `done`/`loop` handles; `errorHandler` edge fires only when its parent **failed**; empty `dataOperation` output (item_count 0) selects no edge. | same, `selectedEdge` |
| Parallelism | `processing_mode: sequential` (default) = 1 node at a time; `parallel` = 2 by default, 1–8 allowed. A node marked exclusive runs alone. | [agenticWorkflowExecution.service.js:51](../../services/agentic/backend/services/agenticWorkflowExecution.service.js#L51) |
| Exclusive kinds | `always`: `artifactTask`, `loop`, `mcpTool`, `qualityAgent`, `stop`; `http_write`: `apiTool`/`apiAgent` when method is not GET/HEAD; repository agents when not optional. | [workflowNodeKinds.json](../../services/agentic/shared/workflowNodeKinds.json) |
| Batch failure | `Promise.allSettled` over the batch; the **first** failure aborts the batch's shared controller, then the run fails. | [agenticWorkflowExecution.service.js:866-885](../../services/agentic/backend/services/agenticWorkflowExecution.service.js#L866) |
| Loop (connected) | Items in order, `maxParallel: 1` for body steps; shared budget 100 batches and 1,000 node executions; collected output ≤ 1,000 items and 2 MB (native) or 128 KB. | same, `executeLoopBody` (≈ line 700-830); [workflowLoopLimits.js](../../services/agentic/backend/workflows/workflowLoopLimits.js) |
| Item failure in loop | `loopItemFailure: continue` only if status ∈ {400, 404, 409, 422} or category `validation`; never for 401/403/408/429/499, provider quota/capacity/request, timeout, configuration, uncertain outcome. | [agenticWorkflowExecution.service.js:433](../../services/agentic/backend/services/agenticWorkflowExecution.service.js#L433) |
| Retries | 0–2, delay ≤ 10 s. Allowed only for `agent`, `llmAgent`, `customAI`, loop-`customAI`, and HTTP GET/HEAD. Validation rejects retries on every other kind. Retry never replays a terminal output-contract failure. | [runtimeEvents.js](../../services/agentic/backend/workflows/runtimeEvents.js) `canRetry`, `retryable` |
| Node error policy | `stop` or `errorOutput` (route to an Error handler). No "continue on fail" at node level outside loops. | executor line 277-278 |
| Expressions | Whole-value `"$input.a.b"` strings in mappings; `{{ $input.a }}` scalar interpolation in URLs and messages. Paths only (≤ 12 segments, prototype keys blocked). No functions, arithmetic, string ops, ternaries or array methods. | [values.js](../../services/agentic/backend/workflows/nodes/shared/values.js) `mapValues`, `interpolate`, `readPath` |
| Condition | One or up to 20 simple comparisons, combined all/any. Comparison value is **JSON text** (`"\"passed\""`). Both branches receive the same input. | `condition()` in values.js |
| Limits | Trigger input ≤ 16 KB; per-node output size capped; data operation items ≤ 1,000 and 128 KB; workflow deadline ≤ 1 h; artifact node timeout ≤ 1 h; other nodes ≤ 70 s (specialists 150 s). | executor constants; [dataValues.js](../../services/agentic/backend/workflows/nodes/shared/dataValues.js) |
| Resume | Temporal runs only; resume restarts from the **owning loop**, not a loop item; completed effect-capable steps need an operator attestation. | [resumePlan.js](../../services/agentic/backend/workflows/resumePlan.js) |
| Approval gates | **Rejected** at validation: "Approval gates are preview-only." | executor line 236 |
| Unattended triggers | Require the Temporal worker; without it, development fallback runs 2 workflows at once and queues ≤ 20 in memory. | executor lines 241, 295 |

## 3. Parity matrix against n8n

Legend: **Have** = equivalent exists; **Part** = partial; **Gap** = missing. "Impact" is for this product's QA workflows.

| Capability | n8n | HelloTest | Status | Impact |
|---|---|---|---|---|
| Expression language (`{{ $json.x.toUpperCase() }}`) | Full JS-like expressions | Path-only references | Gap | High |
| Code node | JavaScript/Python in sandbox | None | Gap | High |
| Item model (each node processes N items, pairedItem lineage) | Native | Per-node `data` blob; loops synthesise items; merge/data ops carry `paired_items`/`source_items` | Part | High |
| IF with multiple rules | Yes | Yes (≤ 20, all/any) | Have | — |
| Switch (≤ N routes, fallback, rename output) | Yes | Yes (`dataOperation: switch`, ≤ 10 routes, fallback) | Have | — |
| Else-if chains on a single node | Switch | Switch (item routing) | Have | — |
| Loop over items with batch size | Split in Batches / Loop | `loop` (workflow mode, 1–100 batch) | Have | — |
| Parallel branches with independent failure | Yes (branches continue; "continue on fail") | Fail-fast aborts siblings | Gap | High |
| Per-node **Continue on Fail** | Yes | No (`stop` or `errorOutput`) | Gap | High |
| Per-node retry (max tries, wait) | Any node | Specialist and GET/HEAD only; ≤ 2 | Part | High |
| Error workflow / Error trigger | Yes | Error handler node (passive) | Part | Medium |
| Merge: append, by position, by key, all combinations, choose branch | Yes | Yes | Have | — |
| Merge: **wait for any** (first wins) | Yes | No | Gap | Medium |
| Merge > 2 inputs for combine | Yes (v3) | Exactly two for combine modes | Part | Low |
| Wait: time, specific date, webhook resume, form | Yes | ≤ 60 s in-process only | Gap | High |
| Human approval / form step | Wait + Form/Send & Wait | Rejected at validation | Gap | High |
| Sub-workflow (Execute Workflow) | Yes | None | Gap | High |
| Webhook / schedule / event triggers | Yes | Manual, schedule, signed webhook, project event (Temporal required for unattended) | Have | — |
| Test a single node with pinned data | Yes | Selected-step execution exists; no pinned sample data | Part | Medium |
| Credentials manager | Yes | Managed connections; secret refs | Have | — |
| Set / Edit Fields, Rename Keys | Yes | `editFields`; no rename | Part | Low |
| Aggregate/Summarize (count, sum, avg, group by) | Yes | Collect lists only | Gap | Medium |
| Date & Time, Crypto, Compare Datasets, XML/HTML/Markdown | Yes | None | Gap | Medium |
| HTTP Request: auth types, pagination, binary, retry, batching | Rich | JSON, cursor pagination (GET), managed connection | Part | Medium |
| Binary data (files, screenshots) | Yes | None in the item model | Gap | Medium |
| Workflow versioning, publish, rollback | Yes | Accepted snapshots; draft/active status | Part | Medium |
| Execution history: filter, search, retry failed, compare | Yes | History with status filter; resume (Temporal) | Part | Medium |
| Node notes / sticky notes, colour, group | Yes | Not found (verify) | Gap | Low |
| Import/export workflow JSON | Yes | `buildN8nPayload` emits an n8n-*shaped* JSON with `hellotest.agentic.*` node types; not importable by n8n | Part | Low |
| AI nodes (agent, chain, tools, memory) | Yes | Specialists, custom AI, MCP, knowledge | Part | — |
| Rate limiting and concurrency per workflow | Queue mode, settings | Shared budget; 2 local / ≤ 20 queued fallback | Part | Medium |

## 4. Node-by-node audit

For each node: **Intent** (what its label and description promise) · **Reality** (code) · **I/O** · **Verdict** (Sound, Gaps, Misleading, Duplicate) · **Gaps** · **Improve**. IDs `N-n` are findings.

### 4.1 Start

#### Trigger (`trigger`)
- **Intent.** "Accept workflow input."
- **Reality.** Returns `{ request: run.input_payload }`. No incoming edges, one outgoing. Input is a raw JSON object ≤ 16 KB. Schedule, signed webhook and project-event triggers are configured in `WorkflowTriggerSettings` and require Temporal for unattended runs.
- **I/O.** Out: `request`. Downstream reads it as `$request.*` or `$input.*` (first node).
- **Verdict.** Sound engine, weak authoring.
- **Gaps.** **N-1** Input is a JSON textarea (`Workflow input JSON` + `Format JSON`), not a typed form generated from the workflow's own expectations (Sprint picker is the lone exception). Typos fail at run time (Sprint ID vs label confusion is documented in the Sprint Automator doc). No sample/pinned payload for dry runs. One trigger per workflow.
- **Improve.** Typed trigger schema (`fields: [{name,type,required,picker}]`) generated from downstream node requirements (e.g., an `automation-engineer` node contributes `manual_test_case_id`, `automation_start_url`); a "Use sample payload" button; allow multiple triggers merging into one start.

### 4.2 Call and read data

#### HTTP Request (`apiTool`)
- **Intent.** "Call an approved HTTP API."
- **Reality.** GET/HEAD/POST/PUT/PATCH/DELETE/OPTIONS through a managed connection; inline auth rejected; JSON body mapped with `$path` values; GET-only cursor pagination (cap 100 items for the Sprint resource); retry only GET/HEAD; exclusive when it writes. Special resources `sprintStories` (via API key connection) and `workspaceSprintStories` (session, no connection). Output `{ data|request... }` via `callHttp`.
- **Verdict.** Gaps.
- **Gaps.** **N-2a** Two special resources hide inside a general node: a user who picks `sprintStories` gets a different validator and a hard-coded `page_size=20` and path rewrite. **N-2b** No response handling options (status-code branching, "never error", binary/text/JSON choice, headers output), no per-request timeout beyond node timeout, no rate limit. **N-2c** No body templating beyond whole-value `$path` (cannot build a string like `"Bearer " + $x`).
- **Improve.** Separate "Read Sprint Stories" into its own *Product data* node family (Stories, Sprints, Cases, Runs, Defects) with typed outputs; HTTP node gets "On non-2xx: fail | continue with status", response format, header output, retry for idempotent verbs and idempotency keys for others.

#### API Agent (`apiAgent`) — **Misleading**
- **Intent.** "Design and interpret approved API requests and responses."
- **Reality.** `module.exports = definition('apiAgent', httpRequest.implementation)`. It is the HTTP Request node. Its defaults carry `agentId`, `model`, `intent`, `instructions`, `prompt`, `apiValidationMode: 'schema-and-status'`, none of which the HTTP code reads. No model call occurs. The frontend lists it as legacy (`legacyNodeKinds = {llmAgent, apiAgent}`).
- **Gap.** **N-2** The label sells AI design and interpretation; the behaviour is a plain call. Stale default fields look configurable but are inert.
- **Improve.** Remove from the palette (keep alias for old workflows with a migration note), or implement what it claims: an *HTTP request with AI assist* that (a) drafts a request from an OpenAPI source, (b) validates the response against the schema and status, (c) emits `validation: {passed, issues[]}`. Strip inert defaults.

#### Read web page over HTTP (`webAgent`) — **Duplicate / Misleading**
- **Intent.** "Fetch the page from the configured endpoint with an HTTP GET request." (renamed since 24 Nov; the earlier mis-description is fixed).
- **Reality.** A line-for-line copy of the HTTP node's validator and executor with the method forced to GET. Palette group "AI reviews and source analysis" although no model is involved. Defaults still include agent fields (`agentId`, `model`, `intent`, `prompt`, `webSourceMode: supplied-evidence-only`, `externalLinksKey`). It returns the HTTP body; there is no rendering, link extraction, text extraction or screenshot.
- **Gaps.** **N-3** Copy-pasted implementation (two code paths to maintain, already drifted: webAgent lacks the `WORKSPACE_SPRINT_STORIES` branch). Wrong palette group. Output for a modern SPA is an empty shell. No node renders a page.
- **Improve.** Delete the copy: make it an alias of HTTP Request with `method: GET` preset. Add a real **Browse page** node (roadmap P2-4) that returns rendered text, title, links, a masked screenshot reference and console/network summaries via the TestEngine's Playwright runtime already used by the Browser Quality Agent.

#### MCP server tool (`mcpTool`)
- **Intent.** "Call an enabled tool on a configured MCP server."
- **Reality.** Resolves a connection, checks the tool is enabled and its hash is pinned, maps JSON arguments with `$path` values, timeout ≤ 30 s default, retries forbidden, always exclusive.
- **Verdict.** Sound.
- **Gaps.** **N-4** Arguments are a JSON text box rather than a form from the tool's input schema (the catalog UI already knows the schema); no output schema, so downstream mapping is trial and error. Tools that mutate and tools that read are treated the same (all exclusive).
- **Improve.** Render arguments from the tool schema with `$path` pickers; classify tools read/write from MCP annotations so read tools can run in parallel; expose the tool's output schema for downstream path suggestions.

### 4.3 Read project context (Knowledge, Repository, Run evidence)

#### Knowledge search, Repository evidence, Run evidence (`knowledgeTool`, `repositoryTool`, `testOpsTool`) — **Duplicate / Misleading**
- **Intent.** Knowledge: "Query HelloTest knowledge context." Repository: "Read repository or object metadata." Run evidence: "Read permitted run and execution evidence."
- **Reality.** `knowledgeTool.js` and `testOpsTool.js` contain the same function body; the only difference is a constant `kind`. All three call `knowledgeRetrieval.retrieve` with a query string and a filter: Run evidence = `source_kinds: ["execution"]`, Repository = `["knowledge_item","file","text"]`. Budget: 15 s, **10 evidence items**, zero query cost. The Run evidence default query is "Recent test runs and results". `testOpsAction` accepts only `read-runs`.
- **I/O.** Out: `data` (evidence items), `context_packet_id`, `limitations`. Items are retrieval chunks, not structured run rows.
- **Verdict.** Misleading.
- **Gaps.** **N-5** *Run evidence is not a runs query.* It reads whatever the knowledge index holds about executions, so it is stale until indexed, returns ≤ 10 text chunks, cannot filter by status, suite, date, environment or case, and cannot give a failing-run list as items to loop over. A "Failure triage" workflow cannot be built on it. **N-6** Repository evidence cannot read automation code or object repository entries directly. **N-7** Three nodes, one implementation: each fix must be applied three times.
- **Improve.** Introduce **Get records** nodes backed by service APIs, with filters and paging, returning arrays of typed items: `Runs` (status, date range, suite, environment, limit), `Test cases`, `Stories`, `Defects`, `Objects`, `Automation code`. Keep **Knowledge search** as the retrieval node (it is correct for that job) and add "top K", score threshold and citation output. One shared implementation, three presets.

### 4.4 AI reasoning

#### Workspace specialist (`agent`), Specialist review (`llmAgent`), Custom AI (`customAI`)
- **Intent.** Specialist: evidence-backed review with proposals and handoffs; Review: "Reason over intent, RAG context, and upstream output"; Custom AI: "Review connected input with your own prompt and model."
- **Reality.** `agent` and `llmAgent` use the same `specialistExecution.execute` and validator (the latter is marked legacy). `customAI` calls the same review function with `agentId: quality-evaluator`, `customTask: true`. Retries 0–2 allowed. Specialist cap: 4 nodes per workflow. Timeouts: specialist 150 s, custom 150 s. Upstream model text is labelled a *proposal*, never evidence (good rule).
- **I/O.** Out: a review object (summary, findings, citations, readiness, `session_id`). Downstream reads fields by path; there is no declared output schema per specialist.
- **Verdict.** Gaps.
- **Gaps.** **N-8** Three kinds for one job; Custom AI is hard-wired to the *evaluator* agent id, so its "own prompt" runs inside an evaluator frame (the label implies a blank slate). **N-9** The cap of 4 specialists is a count, not a budget (24 Nov W7, still open). **N-10** Output is not typed, so a Condition after a specialist can only test free-form paths (e.g., `input.readiness.status`); the author must know the shape. **N-11** `insufficient_evidence` readiness stops the whole run (top level) or the whole loop (inside a loop): one thin Story halts the rest. (Native tasks use `verification.needs_input` instead and do not stop.)
- **Improve.** Merge to one **AI step** node with presets (Specialist, Evaluator, Custom); mandatory **output schema** (JSON Schema, with defaults per preset) that the validator enforces and the inspector exposes as path suggestions; replace the 4-specialist cap with a token/model-call budget; make `insufficient_evidence` a routable outcome (`needs_evidence` port) instead of a run stop.

#### Source analysis (`repositoryAgent`)
- **Intent.** Analyse GitHub source with a repository agent (Python semantic compiler: API tests, object repository, knowledge, components).
- **Reality.** Counts as a specialist; `repository_review` exclusivity unless `repositoryOptional` and agent type is `object_repository`/`api_tests`; 180 s.
- **Verdict.** Sound (the strongest "Strong" in the 24 Nov catalog).
- **Gaps.** **N-12** Findings are `review_required: true` with static confidence only; there is no step that turns accepted findings into saved Objects or API cases (needs the action nodes below).

#### Browser Quality Agent (`qualityAgent`)
- **Intent.** "Run a bounded Browser Quality Agent on a project application and return its validated assessment."
- **Reality.** Creates a quality run via an idempotency key (`workflow-node:<hash(run,node,iteration)>`), polls every 1 s up to 240 s, max 6 actions, `allow_form_submission: false`, cancels the run if the node stops early, returns assessment, ≤ 24 findings, metrics, limitations. Retries forbidden (agent owns recovery).
- **Verdict.** Sound, and it is the only workflow node that really drives a browser.
- **Gaps.** **N-13** `max_actions: 6` and no form submission make it a *smoke observer*; it cannot execute a manual case. Polling is a 1 s busy loop per node. Findings carry only id/severity/title/selector (no screenshots in the output). Target is one path on one environment.
- **Improve.** Allow multiple pages per node via items; return evidence references (screenshot IDs, console/network summaries); expose `max_actions` and an allow-list of form submissions with environment-level safety; use webhook/callback completion instead of polling.

### 4.5 Native AI tasks

#### Native AI task (`artifactTask`): Story Assurance, Test Case Generator, Test Case Quality Assurance, Test Data Generator, Automation Build Agent
- **Intent.** "Pass revision-pinned Story packets through native assurance, Test Case authoring and validated automation contracts."
- **Reality.** One node kind with five modes, each tied to the `nativeStory` input contract (or `manualAutomationCase` for the automation task). Always exclusive, timeout up to 1 h, retries not allowed. Two outputs per run: a *public* output row and a *private* revision-pinned execution context that downstream native nodes hydrate. Case-scoped tasks must run inside a `For each Test Case` loop.
- **Verdict.** Sound as a pipeline; Gaps as a node. Detailed per-task analysis is in the companion document.
- **Gaps.** **N-14** Five jobs behind one icon and one kind means five different input contracts, outputs and failure vocabularies in one inspector. **N-15** Not reusable outside the Story packet shape (cannot assure a case from a CSV, a pasted spec or an existing case list). **N-16** No retry at the workflow level (provider 429/503 mid-loop fails the node; the loop item policy refuses to continue after provider failures, so the rest of the Sprint is lost; see E-3).
- **Improve.** Split into five first-class nodes sharing a **Story packet** type; add an *adapter* that wraps any input (case id, text, imported item) into a packet; allow bounded retry for pre-dispatch provider failures with exactly-once semantics from the existing receipt journal.

### 4.6 Control flow

#### Condition (`condition`)
- **Intent.** Route data through true/false branches.
- **Reality.** One comparison or up to 20 (all/any); operators equals, notEquals, exists, notExists, isEmpty, notEmpty, isTrue, isFalse, contains, notContains, startsWith, endsWith, greater, greaterOrEqual, less, lessOrEqual. Path default `input.status`. Output `{matched, data}`; both ports carry `data = input`. Validator only allows `true`/`false` ports.
- **Gaps.** **N-17** Value is JSON text (`"passed"` must be typed with quotes; unquoted `passed` fails with a JSON error). **N-18** Cannot compare two paths (`$input.a > $input.b`) or use arithmetic, regex, date or length. **N-19** No "continue to both and mark", and no else-if without a Switch node; a skipped branch is invisible except for the `branch_selected` log line.
- **Improve.** Typed value editor (string/number/boolean/null/path), "compare to path", regex, length, date operators; show the *evaluated* left value, operator and right value on the node after a run ("input.status = 'failed' → false").

#### Loop over items (`loop`)
- **Intent.** "Process batches through connected steps, then collect their results."
- **Reality.** Four actions: *Connected workflow steps* (`workflow`), *Map fields* (`transform`), *AI review* (`customAI`), *Native Story pipeline* (`storyPackets`). Connected mode: `loop` port enters the body, the last body step returns to `continue`, `done` emits the collected results. Items 1–100, batch size 1–100, `loopItemFailure: stop | continue`, per-loop timeout ≤ 1 h, shared budgets across nested loops.
- **Gaps.** **N-20a** Copy contradiction: the editor says "other actions support 10 items" while validation accepts 1–100. **N-20b** `storyPackets` mode is a hidden Story loader (it calls `loadStory` and returns `{story_id, story_revision}` packets) that overlaps the *For each Story → workflow* wiring the template actually uses. **N-20c** Body steps always run with `maxParallel: 1`; items are strictly sequential; there is no "run N items concurrently" option (n8n's sub-workflow-per-item pattern) even for read-only bodies. **N-20d** `continue` after a failed batch records `iteration_failures` but the *Output* does not offer a "retry failed items" action. **N-20e** `needsReview` (insufficient evidence from a specialist) breaks the whole loop.
- **Improve.** Simplify to one loop with options; delete or hide `storyPackets`; add `concurrency: 1–N` for bodies whose nodes are non-exclusive; add `onItemFailure: stop | continue | continue-and-retry-once`; add "retry failed items" as a run action that replays only failed batches with the same lineage; make needs-evidence an item outcome.

#### Merge (`aggregator`)
- **Intent.** "Wait for branches, append items, match fields or combine by position."
- **Reality.** Modes: waitAllAppend, waitAllMerge (legacy, listed last), combinePosition, combineMatching (inner/left/right/outer/non-matches; first or all matches), combineAll, chooseInput. Combine modes need exactly two inputs; ≤ 1,000 items per input and per output; clash policy preferFirst/preferLast/keepBoth; deep merge toggle. A branch that did not provide output contributes `{ data: [] }`. Native checkpoints cannot be joined by generic field joins.
- **Gaps.** **N-21** A failed or skipped input is silently an empty list (`status: skipped, output.data []`), so downstream cannot tell "empty" from "missing"; the node returns `sources[].status` but the path to read it is not offered. **N-22** No *wait for any*. **N-23** Matching fields are a JSON array in a textarea. **N-24** The default `mergeMode` in the template is `waitAllAppend` but the legacy mode is still reachable.
- **Improve.** `Missing input policy: fail | treat as empty | route to "incomplete" port`; add `waitAny`; field-pair editor with pickers; remove the legacy mode from the picker (keep for migration).

#### Wait (`wait`)
- **Intent.** "Pause this branch for a configured duration."
- **Reality.** `setTimeout` in the executing process, 0–60,000 ms, node timeout must exceed it. Not durable (a worker restart loses the timer). No wait until a time, event or approval.
- **Gap.** **N-25** No durable or event-driven waiting (see E-7, E-11).
- **Improve.** Durable timers on Temporal; modes *for duration*, *until date/time*, *until webhook/event*, *until approval*.

#### Stop with error (`stop`)
- Sound. Gap **N-26**: no "stop and mark as success/needs review" variant.

#### Error handler (`errorHandler`) — **Misleading**
- **Intent.** "Handle failed node output"; descriptor default says "route it to a safe recovery path", route `notify-and-continue`.
- **Reality.** The executor returns `{ data: [source records], recovered: true }` and nothing else. `errorRoute` is stored but never read. Parent must be set to "Route to error handler". 401/403/499 and uncertain outcomes still throw.
- **Gap.** **N-27** The node name, summary and `errorRoute` setting promise notification and continuation; the node only passes the failure record on. The run is then summarised as "finished through its error recovery path".
- **Improve.** Real actions: retry parent (with changed inputs), route by failure category (retryable, configuration, validation, permission), notify, create defect/task draft, then continue or stop.

#### Log (`log`)
- Sound; passes input through with an interpolated, sanitised message. Gap **N-28**: logs are only visible per node in the run; no workflow-level log search or export.

### 4.7 Shape data

#### Map JSON (`transform`)
- **Reality.** Whole-value `"$path"` copy only; ≤ 16 KB mapping; ≤ 12 depth. Cannot concatenate, default, format, rename conditionally.
- **Gap.** **N-29** Two nodes for one concern (Map JSON and Edit Fields); neither supports expressions (E-1).
- **Improve.** Merge into **Set** with an expression editor.

#### Data operation (`dataOperation`)
- **Operations.** editFields, splitOut, aggregate (collect lists/fields only), limit, sort (typed, deterministic), removeDuplicates, filter, switch (≤ 10 routes + fallback).
- **Reality.** Each requires an array at the Items path; ≤ 1,000 items and 128 KB in and out; provenance (`source_items`) per output.
- **Gaps.** **N-30** No summarise (count, sum, min, max, group-by) which every reporting workflow needs; no rename keys; no date/time; no compare datasets. **N-31** Conditions and routes are JSON arrays edited as text. **N-32** A non-array input fails with "Items path must resolve to an array... use Map JSON to wrap" instead of auto-wrapping.
- **Improve.** Add **Summarize**, **Rename keys**, **Date & Time**, **Compare datasets**; auto-wrap scalars with an explicit notice; visual rule builders for Filter and Switch.

### 4.8 Finish

#### Output (`output`) — **Misleading**
- **Intent.** "Publish result."
- **Reality.** No configuration (`validate: () => []`), no outgoing connection. It copies its input into the run record and adds `reviews`, `sources`, and, when an upstream native `automation-engineer` ran, `automation_counts {verified, unverified, failed, needs_input}`, `iteration_failures`, `automation_execution_review_count`. It publishes nowhere.
- **Gap.** **N-33** Same as 24 Nov W4 (still open): no name, no schema, no destination. "Publish" suggests an external effect that does not happen.
- **Improve.** **Result** node with a declared result schema (title, summary, metrics, table, links), destinations: show on run, save report, attach to record, notify; multiple named results per workflow.

## 5. Cross-cutting engine findings

### E-1 No expression language, no code node
- **Current.** Paths only (section 2). All logic that is not a comparison must be encoded as `$path` copies. n8n authors use expressions in nearly every field.
- **Effect.** Authors cannot format a title, build an `Authorization` suffix, concatenate, compute a pass rate, test array length or branch on a computed value. They add nodes or give up.
- **Improve.** A sandboxed expression engine (deterministic, no I/O, time-boxed, allow-listed functions: string, number, array, date, JSON; `$item`, `$json`, `$node["x"].json`, `$input`, `$iteration`), used in every field with a preview ("Result: 42"); a **Code** node (JavaScript) running in the same sandbox with a 1 s budget and 1 MB output cap. Keep receipts: the expression text and its evaluated result belong in the node record for replay.

### E-2 Parallelism is opt-in, narrow and fail-fast
- **Current.** Default `sequential`; `parallel` runs up to 2 (1–8) *non-exclusive* nodes together. Exclusive kinds (native tasks, loops, MCP, quality agent, HTTP writes, stop, repository reviews) block parallelism around them. In a batch, the first failure aborts the others. Loop bodies are sequential and items are sequential. The SpecToScript template is the only shipped parallel graph (`max_parallel_nodes: 3`, source branches only).
- **Effect.** The expensive work (native tasks and automation builds) can never overlap; a 20-Story Sprint is a single serial queue. A transient failure in one parallel branch cancels useful work in another.
- **Improve.** (1) **Independent branch failure**: a branch failure marks that branch failed and lets siblings finish; the run decides success by the merge/output policy (all, any, k-of-n). (2) Per-loop `concurrency` for bodies with no shared mutable effects; the receipt journal already makes native tasks idempotent per `(run, node, iteration_path)`. (3) A workflow-level concurrency cap and a visible queue (n8n queue mode analogue) so shared capacity (model rate limits, TestEngine slots) is governed centrally. (4) Show planned parallelism in readiness ("these 3 nodes will run together").

### E-3 Error model and retries
- **Current.** Section 2. Typed guides exist for 22 codes ([failureResolutions.js](../../services/agentic/backend/workflows/failureResolutions.js)); 24 Nov W1's "opaque failure" is substantially closed (the sample of 7 failure codes now has `cause/action/owner/retry`). Still open: W2 (action nodes), W4 (Error handler), W5 (loop failure isolation is partly closed: `continue` exists, restricted to validation-class failures).
- **Effect.** A Sprint of 20 Stories where Story 7 hits a provider 429 stops the loop and the run; Stories 8–20 produce nothing. A `NODE_TIMEOUT` on one case does the same.
- **Improve.** A **failure policy matrix** per node: `retry(n, backoff)` for pre-dispatch transient errors (provider 429/5xx before any generation was received, using `generation_received` and `effect_dispatched` flags that already exist), `continue`, `route`, `stop`, with item-level defaults (`continue` for transient and validation; `stop` for authorization, configuration, uncertain outcome). Per-run **budget of tolerated item failures** (for example stop after 3 consecutive provider failures to avoid burning quota). A "retry failed items" run action.

### E-4 Merge semantics hide partial results
- Covered in N-21/N-22. Also the readiness check cannot tell an author that a merge sits after a branch that can be skipped by a Condition.

### E-5 Typed handoff exists only in the native pipeline
- **Current.** Native nodes exchange a revision-pinned `execution_context` (Story packet: `story_id`, `story_revision`, `cases[]` with `client_id`, `case_assurance[]`, `test_data_by_case`, `automation_by_case`, failures by case). Everything else exchanges `{data: any}`.
- **Effect.** Downstream authors learn shapes by opening the previous node's JSON.
- **Improve.** **Port schemas**: each node declares an output JSON Schema; the inspector shows "Available fields" under *Input* with types and examples from the last run; invalid wiring (a node expecting a Story packet fed by HTTP) is a design-time error, not a 422 at run time. Add a compatibility badge on edges.

### E-6 Item model and lineage
- **Current.** Data operations track `source_items`; merge tracks `paired_items`; loops track `paired_items`. There is no global item identity.
- **Improve.** First-class items `{json, meta:{id, paired:[...]} }` across all nodes with "Item N of M" views (see outcome view in section 6).

### E-7 Durable waiting and external events
- Covered by N-25. Dependencies: Temporal signals and an inbound `resume` URL. Approval gates are explicitly rejected today (`requiresApproval` → validation error), so *human-in-the-loop* is only possible through the post-run "accept draft" UI.

### E-8 Sub-workflows and reuse
- **Current.** None. Template re-use is by copying.
- **Improve.** **Run workflow** node with typed inputs/outputs, depth limit, shared budgets. Enables "per case automation" as a sub-workflow executed per item, and gives concurrency a safe unit.

### E-9 Triggers and input
- Covered by N-1. Additionally, schedule/webhook/event triggers need Temporal and are therefore unavailable in the development fallback (clear message exists: good).

### E-10 Limits as product surprises
- 100 nodes, 300 edges, 100 loop items, 1,000 body executions, 1 h deadline, 128 KB per data operation, 16 KB input, 2 MB native collection. Most are announced only when exceeded. **Improve:** a **capacity panel** before run (the Sprint workflow already shows "supports at most N Stories") generalised to all loops: estimated batches, executions, model calls, wall-clock range, the limiting factor.

### E-11 Human approval
- **Current.** Rejected at validation. **Improve.** A **Review/Approve** node (assignee or role, timeout, approve/reject/comment, outcomes as ports) writing a durable wait; every effectful node gets an `approval: none | required` setting; results land in the receipt journal.

### E-12 Resume granularity
- Resume restarts from the owning loop. For a 20-Story sprint failing at Story 17, resume replays the loop; whether completed iterations are reused depends on per-iteration receipts (inferred: not item-granular). **Improve:** item-level resume using the existing per-iteration receipts and `iteration_path`.

### E-13 Test and debug experience
- **Current.** Selected-step execution exists (`target_node_id`); per-node JSON/table views; execution snapshot download.
- **Lacking.** Pinned sample data per node, "execute from here with last data", expression preview, variable inspector for loop state (`$iteration`), run diff, "why was this branch skipped?" explanation.
- **Improve.** Pin/unpin data; **explain** panel on skipped nodes ("Skipped because Condition 'Check status' selected `false`; this node is on `true`"); run-to-run diff.

## 6. Canvas, inspector and outcome view

### 6.1 Authoring surface
| Area | Current (V-code) | Gap | Improve |
|---|---|---|---|
| Node palette | Search nodes; groups: Start, AI reviews and source analysis, Connections and servers, Project capabilities, Data and flow, Results and recovery, Native artifact tasks. "Specialist limit reached" disabled state. | Duplicate/legacy kinds appear in groups ("Read web page" under *AI reviews*); no recents/favourites; no per-node purpose examples. | Regroup by job (Start · Read · Think · Act · Shape · Flow · Finish); hide legacy kinds; show "Used in: Sprint Automator". |
| Canvas | Fit at readable zoom, focus selected, insert node on edge, loop return edge style, undo/redo with ⌘/Ctrl-Z, step find. | No minimap, multi-select, copy/paste, grouping, sticky notes, auto-layout button (layout exists internally), node colour/status badges on design canvas (verify). | Add the missing editing primitives; a "tidy" action; edge labels for ports. |
| Ports | Handles for `true/false`, `loop/done/continue`, switch routes, `input-1/input-2`. | No port tooltips with data shape; merge inputs are positional (`input-1`, `input-2`) without names. | Named ports with schema previews. |
| Inspector | Tabs for configuration, input, output, execution log, model calls; "Node configuration JSON" advanced editor; execution settings (timeout, on error, retries, log level). | Advanced JSON is an escape hatch that many fields rely on (match fields, routes, conditions values, mappings). Retry options are disabled with an explanation for most nodes. | Visual editors for every JSON field; schema-driven forms for MCP arguments and native task options. |
| Readiness | "Review execution readiness" with blockers/warnings, capacity text for Sprint workflows. | Blockers are text; no click-to-focus the offending node/field (verify). | Link each blocker to node and field; show estimated duration and cost. |
| Settings | Name, description, processing mode, max parallel nodes, max duration, publication mode. | `processing_mode` and `max_parallel_nodes` are workflow settings, but parallel eligibility is per node and invisible. | Show parallel groups on the canvas; per-node concurrency hints. |

### 6.2 Outcome view
- **Current.** Execution list with status filter; run details with metrics; execution canvas with Previous/Next step; node details with Input, Output, JSON/table/parsed-JSON, "Copy a path", loop batch results, failed loop batches panel, model calls and agent activity views, failure cards (*What happened / How to resolve it / Who can help / When to retry*), snapshot download, resume (Temporal), Sprint drafts section, accept-draft actions.
- **Lacking.**
  1. **No item-level matrix.** A Sprint with 12 Stories × 5 cases shows nested `<details>` per Story, then per case: no table of *case → assurance → data → automation → verified?* with counts and filters. (Sprint-specific detail in the companion doc.)
  2. **No run summary that answers "what should I do now?"** The Output node gives counts, not next actions (retry failed items, open N cases for review, add missing data).
  3. **No time/cost rollups** per node/iteration (duration exists per node; model usage lives in a separate tab).
  4. **No run diff** or "re-run with the same input" with a visible delta.
  5. **Skipped nodes lack a reason** in the canvas beyond the log (the executor stores `skip_reason` for loop bodies).
  6. **Large outputs**: JSON view pages up to 100 fields/rows and 12 columns; downloading the snapshot is the only way to see more.
- **Improve.** A **Run summary** header (status, duration, counts by outcome, top 3 blockers with one-click actions); an **Items table** for loops with columns from the loop's declared result schema, filter by outcome, row-level retry; per-node **cost and time**; "why skipped" chips; compare two runs.

## 7. Roadmap

### Phase 0 — one to two weeks: honesty and correctness

| # | Change | Acceptance |
|---|---|---|
| P0-1 | Rename or implement `apiAgent`, `webAgent`; delete the inert defaults; point both to HTTP Request with presets; hide as legacy in the palette | No node labelled "agent" lacks an agent; palette contains no duplicate behaviour |
| P0-2 | Rename `Run evidence` to *Knowledge: run evidence (indexed)* until P2-2 exists; show its 10-item cap and index freshness | The label states what it reads |
| P0-3 | Error handler: either implement `notify` + `continue` or remove `errorRoute`; text must match behaviour | No stored setting without behaviour |
| P0-4 | Output node: name it **Result**, accept an optional title and field selection; say "shown on the run" | Label matches effect |
| P0-5 | Fix loop copy contradiction (10 vs 100) | Single stated limit |
| P0-6 | Merge: surface `sources[].status` and a "missing input" policy default `fail` | A failed input cannot become an empty list silently |
| P0-7 | Condition: typed value editor (no manual JSON quoting) | Typing `passed` works |
| P0-8 | Palette regroup and legacy hiding | Same behaviour, clearer groups |

### Phase 1 — one quarter: expressiveness and resilience

| # | Change | Acceptance |
|---|---|---|
| P1-1 | Expression engine + Code node (E-1) | Every text field accepts expressions with preview; replay stores evaluated values |
| P1-2 | Independent branch failure and per-node failure policy matrix (E-2, E-3) | A failed branch does not cancel siblings; item-level retry for transient errors |
| P1-3 | Per-loop concurrency for non-exclusive bodies; retry-failed-items action | Bodies of read-only nodes run N at a time with deterministic order of results |
| P1-4 | Durable Wait + Review/Approve node (E-7, E-11) | A workflow can wait for approval for days and resume after a worker restart |
| P1-5 | Port schemas and design-time compatibility checks (E-5) | Wiring a Story packet node after an HTTP node is flagged on the canvas |
| P1-6 | Visual editors for JSON fields (match fields, routes, mappings) | No required field is JSON-only |

### Phase 2 — next quarter: breadth and reuse

| # | Change | Acceptance |
|---|---|---|
| P2-1 | Sub-workflow node and per-item sub-workflow loops (E-8) | A per-case automation workflow can be called per item with typed I/O |
| P2-2 | **Get records** nodes (runs, cases, stories, defects, objects, automation code) | A failing-run triage workflow reads structured runs by filter |
| P2-3 | Action nodes with propose → approve → apply: create defect, update case, start run, notify (24 Nov W2) | Failure Analyst → defect draft → approval → created defect, with receipts |
| P2-4 | **Browse page** node on TestEngine (render, extract, screenshot ref) | A page-evidence workflow works on an SPA |
| P2-5 | Summarize, Rename keys, Date & Time, Compare datasets | Reporting workflows need no Code node |
| P2-6 | Run summary, items table, per-node cost/time, run diff (section 6.2) | A reviewer finishes triage from the summary alone |

### Phase 3 — later
Typed item model with global lineage; workflow versioning with publish/rollback and diff; shared concurrency/queue governance; import/export to a real, documented workflow JSON; template marketplace with typed trigger forms.

## 8. Measures and test plan

| Measure | Baseline | Target |
|---|---|---|
| Nodes whose behaviour matches their label | about 18 of 24 (reviewer count: the 6 over-promising or duplicate kinds in the verdict are excluded) | 24 of 24 |
| Fields editable only as JSON text | ≥ 9 (match fields, routes, mapping, conditions values, trigger input, MCP args, aggregate fields, sort fields, filter conditions) | 0 required |
| Runs that finish with partial results after one transient provider failure | 0 (loop stops) | ≥ 95 % of eligible items |
| Wait duration supported | ≤ 60 s | days (durable) |
| Time to build "failed runs → defect draft → approval" | not possible | < 30 min for a new author |

Test plan per change: contract tests for node I/O schemas; scheduler property tests (ready rule, exclusivity, independent failure); loop concurrency determinism tests (result order equals input order); Temporal replay tests for durable wait and resume; expression sandbox fuzzing (prototype keys, time and size budgets); UI tests for each visual editor; Playwright run of the template library on a fixture workspace.

## 9. Risks and decisions

| # | Decision | Recommendation |
|---|---|---|
| D1 | Is the workflow product a *general* engine or a QA-flow runner? | General enough for QA flows: expressions, sub-workflows, approvals, get-records. Do not chase n8n's 400 integrations; use MCP and HTTP for breadth. |
| D2 | Expression language choice | JSONata or a restricted JavaScript subset in a locked sandbox; JSONata is safer to bound (no I/O, no loops unless allowed). |
| D3 | Independent branch failure by default? | Yes for new workflows (fail-fast stays for existing, versioned in `settings`). |
| D4 | Item-level concurrency default | 1 for native tasks until model and TestEngine capacity are governed; configurable up to a per-workspace cap. |
| D5 | Legacy kinds | Keep aliases for stored workflows; migrate on open with a visible change note. |
| Risk | Replay safety when expressions or concurrency are added | Store evaluated expressions and the exact item order in the receipt; keep exclusivity for effectful nodes. |

## 10. Evidence index

| Claim | Source |
|---|---|
| 24 node kinds, defaults, ports, exclusivity | [workflowNodeKinds.json](../../services/agentic/shared/workflowNodeKinds.json) |
| Registry and base definition | [nodeRegistry.js](../../services/agentic/backend/workflows/nodeRegistry.js), [nodes/definition.js](../../services/agentic/backend/workflows/nodes/definition.js) |
| `apiAgent` = HTTP implementation | [nodes/apiAgent.js](../../services/agentic/backend/workflows/nodes/apiAgent.js) |
| `webAgent` copy of HTTP | [nodes/webAgent.js](../../services/agentic/backend/workflows/nodes/webAgent.js) vs [nodes/apiTool.js](../../services/agentic/backend/workflows/nodes/apiTool.js) |
| `knowledgeTool`/`testOpsTool` identical body, 10-item cap | [nodes/knowledgeTool.js](../../services/agentic/backend/workflows/nodes/knowledgeTool.js), [nodes/testOpsTool.js](../../services/agentic/backend/workflows/nodes/testOpsTool.js) |
| Error handler passive | [nodes/errorHandler.js](../../services/agentic/backend/workflows/nodes/errorHandler.js) |
| Output has no destination | [nodes/output.js](../../services/agentic/backend/workflows/nodes/output.js) |
| Merge modes and missing-input behaviour | [mergeOperations.js](../../services/agentic/backend/workflows/mergeOperations.js), [nodes/aggregator.js](../../services/agentic/backend/workflows/nodes/aggregator.js) |
| Condition semantics | [nodes/shared/values.js](../../services/agentic/backend/workflows/nodes/shared/values.js) |
| Loop validation and body executor | [nodes/loop.js](../../services/agentic/backend/workflows/nodes/loop.js), [agenticWorkflowExecution.service.js](../../services/agentic/backend/services/agenticWorkflowExecution.service.js) |
| Retry and failure classification | [runtimeEvents.js](../../services/agentic/backend/workflows/runtimeEvents.js), [failureResolutions.js](../../services/agentic/backend/workflows/failureResolutions.js) |
| Scheduling and exclusivity | [workflowScheduling.js](../../services/agentic/backend/workflows/workflowScheduling.js) |
| Resume plan | [resumePlan.js](../../services/agentic/backend/workflows/resumePlan.js) |
| Data operations | [workflowDataOperations.json](../../services/agentic/shared/workflowDataOperations.json), [nodes/data/](../../services/agentic/backend/workflows/nodes/data/) |
| Frontend editors | [operationEditors/](../../services/agentic/frontend/workflows/operationEditors/), [WorkflowConditionFields.tsx](../../services/agentic/frontend/workflows/WorkflowConditionFields.tsx), [WorkflowStudio.tsx](../../services/agentic/frontend/workflows/WorkflowStudio.tsx), [WorkflowExecutionView.tsx](../../services/agentic/frontend/workflows/WorkflowExecutionView.tsx) |
| n8n-shaped export | [workflowGraph.ts `buildN8nPayload`](../../services/agentic/frontend/workflows/workflowGraph.ts) |

## 11. Not verified

- No workflow was run for this review; the "silently empty merge input" and "loop stops on provider failure" behaviours are read from code and should be proven with two fixture runs.
- Whether the canvas has multi-select, copy/paste, minimap or notes was not exhaustively checked in React Flow configuration.
- Whether `buildN8nPayload` is surfaced in the UI was not checked.
- Item-granular resume is inferred from `resumePlan.js`; confirm against a Temporal run.
- Live timings come from the 24 Nov observations and may have changed after the 28 Nov automation-engineer change.
