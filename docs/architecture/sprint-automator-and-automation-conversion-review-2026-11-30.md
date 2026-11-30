# Sprint Automator and manual-case → automation conversion — intent, component review and redesign

Date: 30 November 2026. Reviewer stance: workflow product architect and test-automation architect.
Companion: [workflow-nodes-review-2026-11-30.md](workflow-nodes-review-2026-11-30.md) (engine, parity matrix, all 24 node kinds). Node IDs `N-*` and engine IDs `E-*` below refer to that document.
Builds on: [automation-agents-review-2026-11-28.md](automation-agents-review-2026-11-28.md) (Build, Repair, workflow-node gaps B-*, R-*, W-*), [agents-workflow-automation-product-review-2026-11-24.md](../reviews/agents-workflow-automation-product-review-2026-11-24.md) (E1–E11), [../product/sprint-automator.md](../product/sprint-automator.md) (documented behaviour).

## 0. Evidence and limits

- **V-code**: read in source (paths in section 11). **V-doc**: from the 24 Nov live observations (9 *amazon* runs, all failed at the Automation Engineer node, seven different codes; the longest took 6 min 53 s; 33 *HelloTest Launchpad* runs). **Inferred**: follows from code, not run. **Illustrative**: arithmetic from stated assumptions, not measurements.
- **No workflow, model or browser was run** for this review. The 28 Nov commit "automation engineer node changes" post-dates the live observations, so the failure distribution may have shifted. The first action in section 10 is to re-measure.
- The accuracy of *generated code* was assessed from how it is built and checked, not by sampling generated scripts.

## 1. Verdict

1. **The pipeline is carefully engineered but its intent is not met by default.** The default Sprint Automator produces *assessed manual cases saved to the Library* and *unexecuted automation drafts*. Browser mode defaults to `read_only`, verification to `generate_only`, test data to `synthetic`. A "passed" verification label on those drafts means the generated contract is complete, not that the test ran. (V-code)
2. **The stated intent is not accurate enough to judge success.** "Turn Sprint Stories into assessed Test Cases, test data, and automation drafts" names activities, not an outcome. Nothing in the template measures whether the Sprint is better covered, whether new cases duplicate existing ones, or whether any automation passes. (section 2)
3. **Each node helps the next in a typed, revision-pinned way, but several hand-offs lose information or fail closed too early.** The strict chain (assurance must pass before data, data before automation) is correct for safety and harsh on throughput: one stale or incomplete assessment silently turns a case into "needs input" and the rest of the pipeline skips it. (section 4)
4. **Serial execution inside a 1-hour ceiling makes real Sprints infeasible.** Case builds are sequential; the workflow deadline is at most 3,600,000 ms; one failing case in the 24 Nov sample took up to 6 min 53 s. The loop budget allows 16 Stories at 5 cases each, but wall-clock time will bind first. (section 5, illustrative)
5. **Web conversion is mature in grounding and safety, narrow in verification and in assertion semantics; API conversion is spec-driven and never exercised.** Verification applies only to all-web cases with a Test Environment and `perform_steps`; API-only and mixed cases are always `generate_only`; expected-result coverage uses a narrow English classifier plus model review. (section 6)

### Scorecard (1–5, reviewer judgement)

| Component | Intent fit | Hand-off to next node | Robustness | Observability | Notes |
|---|---|---|---|---|---|
| Trigger and Sprint selection | 4 | 4 | 4 | 3 | Picker works; config split between trigger and nodes. |
| Read all Sprint Stories | 4 | 4 | 4 | 3 | Capacity check is good; stores a revision per Story. |
| For each Story | 4 | 3 | 3 | 3 | `continue` only for validation-class failures. |
| Story Assurance | 3.5 | 3 | 4 | 3 | Assesses but does not change Stories; findings are consumed as text context. |
| Test Case Generator | 3.5 | 4 | 4 | 3 | Positive end-to-end by default; no awareness of existing cases (inferred). |
| For each Test Case | 4 | 4 | 3 | 3 | Sequential; max 10 cases. |
| Test Case QA | 3.5 | 4 | 3.5 | 3 | Gate for everything after it. |
| Test Data Generator | 3 | 3 | 3.5 | 3 | Synthetic by default; cannot establish fixtures exist. |
| Automation Build Agent (web) | 3.5 | 3 | 3.5 | 3.5 | Strong safety; verification off by default. |
| Automation Build Agent (API) | 2.5 | 2.5 | 3 | 3 | Spec-derived; no request executed; no verification. |
| Output and Library publication | 3 | n/a | 3.5 | 2.5 | Counts and per-Story accordions; no next-action summary. |
| Whole workflow vs intent | 2.5 | | 3 | 2.5 | Executes the steps; does not evaluate the outcome. |

## 2. The intent, restated and tested

### 2.1 What the workflow claims
- Template description: "Turn Sprint Stories into assessed Test Cases, test data, and automation drafts." ([workflowTemplates.ts](../../services/agentic/frontend/workflows/workflowTemplates.ts))
- Product doc: ten connected steps; manual cases saved as AI-generated, Draft, Review pending; automation "built using its prepared data and selected Test Environment".

### 2.2 Is that intent accurate?
No, for five reasons:

| # | Problem | Evidence |
|---|---|---|
| I-1 | **Activity, not outcome.** There is no statement of what "done" means (coverage of acceptance criteria, number of executable passing cases, reviewer minutes saved). | Template description and settings carry no success measure. |
| I-2 | **Three different confidence levels in one run.** Story assessment and manual cases are judgements a reviewer accepts; test data is a proposal; automation is code that is only meaningful once executed. The output mixes them without a common "ready to rely on" scale. | Verification labels: `passed` for contract completeness, `needs_input`, `unverified`. |
| I-3 | **Ignores what already exists.** Generation receives the Story and its assurance; existing linked cases are not named as inputs in the call (inferred: `previewRequirementsTestCases({requirements:[story], evidence_scope:{sprint_id, story_id}, ...})`). A second run on the same Sprint would plausibly regenerate overlapping cases. | [artifactTasks.js:818](../../services/agentic/backend/workflows/artifactTasks.js#L818) |
| I-4 | **Unit-of-work mismatch.** Stories describe behaviour; automation needs an application, environment, accounts and data. The Story rarely contains them, so the build step fails or blocks ("missing application context") for reasons the workflow could detect at the start. | 24 Nov: failures `AUTOMATION_UPSTREAM_*`, `AUTOMATION_BROWSER_ENGINE_UNAVAILABLE`; Start URL resolved from environment → node → trigger → single URL in Story text. |
| I-5 | **No feedback from execution.** Nothing runs the automation inside the workflow by default, so nothing can tell the Story Assurance or generator that a case was infeasible. | `automationVerificationMode` default `generate_only`. |

### 2.3 Intent v2 (proposed wording and measures)

> **Given a Sprint, produce reviewed, traceable and executable test coverage for each Story's acceptance criteria, reusing what already exists, and report precisely what remains uncovered and why.**

| Outcome | Measure per run |
|---|---|
| Criteria covered | `% acceptance criteria with ≥ 1 accepted case` before and after |
| No duplicates | `# generated cases merged into / linked to existing cases` and `# new cases rejected as duplicates` |
| Executable | `# automation drafts verified in a Test Engine run / # drafts` |
| Honest gaps | `# cases blocked` grouped by cause (data, environment, ambiguity, provider) |
| Cost and time | model calls, browser minutes, wall-clock per Story and per case |

These measures become the workflow's **Result** (see the companion's N-33) and the acceptance test for the redesign.

## 3. The pipeline as built (verified)

```text
Manual trigger (sprint_id, optional source)
 └─ HTTP/Product read: all Sprint Stories (cursor, ≤ 100) ─► [{story_id, story_revision, title, display_id}]
     └─ For each Story (loop, batch 1, onFailure: continue*)
         ├─ Story Assurance (artifactTask)         ─► story_assurance (report, metrics, findings)
         └─ Test Case Generator (artifactTask)     ─► cases[] (≤ maxCasesPerStory, default 5, max 10), each with client_id
             └─ For each Test Case (loop, batch 1, onFailure: continue*, max 10)
                 ├─ Test Case Quality Assurance    ─► case_assurance[i] {verification, fingerprint, automation_readiness}
                 ├─ Test Data Generator            ─► test_data_by_case[client_id]
                 └─ Automation Build Agent         ─► automation_by_case[client_id] | automation_input_required | automation_failures
 └─ Output (Sprint results and Library cases)
 * `continue` applies only to validation-class failures (see E-3).
```

Cross-cutting facts that shape every stage:
- Native nodes always run alone (exclusive) and cannot retry (N-16).
- Each native node returns a **public row** and a **private revision-pinned context**. Downstream native nodes rebuild from the context, reload the Story, and reject a changed revision (`409 ... Start a new run`). Case-scoped nodes re-check that the packet's case at `caseIndex` has the same `client_id` and fingerprint.
- Automatic publication: `library_publication_mode: automatic`. Successful manual cases are saved as *AI generated · Draft · Review pending*; automation drafts are saved after the build with `verification_status: unverified` and `requires_test_run: true`. Receipts are idempotent per `(run, node, story, case, kind)`.

## 4. Stage-by-stage review: does each node meet its intent and help the next?

Verdict key: **Meets** / **Partly** / **Does not**. "Helps next" asks whether the output is directly usable, complete and trustworthy for the following node.

### S0 Trigger and Sprint selection
- **Intent.** Choose the Sprint and run scope.
- **Reality.** `trigger` returns `request: input_payload`. The Sprint picker (`SprintAutomatorSetup`) preloads 10 permitted Sprints with search; configuration is split: scope (`sprint_id`, optional `source`) lives in the trigger; model, count, format, guidance, environment live on nodes. Legacy trigger fields (`integration_id`, `max_cases_per_story`, `authoring_mode`, `automation_start_url`, `generation_instructions`) are migrated into nodes when a workflow opens ([sprintAutomatorInput.ts](../../services/agentic/frontend/workflows/sprintAutomatorInput.ts)). Trigger input ≤ 16 KB.
- **Verdict.** Meets.
- **Gaps.** **SA-1** The author must open five node inspectors to know what the run will do; the setup panel says "Configure each task in its node." **SA-2** No *run plan* preview (Stories count, cases per Story, estimated time/model calls, which stages will be skipped because the Environment is missing). **SA-3** No choice of *scope within the Sprint* (Stories by status, label, "no cases yet", "changed since last run").
- **Improve.** A single **Run plan** step in the launch dialog: Sprint, scope filter, depth presets (*Assess only*, *Draft cases*, *Draft + data*, *Draft + automation*, *Draft + automation + verify*), Environment, model, with an estimate and a list of blockers before dispatch.

### S1 Read all Sprint Stories
- **Intent.** Hand the loop a complete, stable list of Stories.
- **Reality.** The workspace read (`workspaceSprintStories`) uses the running session, gets one page sized to the computed capacity, fails if `!is_last` ("The selected Sprint exceeds this workflow's N-Story capacity"), and returns `{story_id, story_revision, title, display_id}`. The API-key variant (`sprintStories`, via a managed connection) follows cursors with `page_size=20`, max 100, and fails on repeated cursors.
- **Verdict.** Meets. Capacity-before-run is a strength.
- **Gaps.** **SA-4** Two read paths with different auth (session vs API key) and different failure texts. **SA-5** Whole-Sprint all-or-nothing: a 101-Story Sprint cannot run even partially. **SA-6** Stories already covered are included, so cost is spent re-assessing them.
- **Improve.** One *Get Stories* node (filter by Sprint, status, coverage, changed-since); partition large Sprints into batches the workflow loops through instead of rejecting.

### S2 For each Story
- **Intent.** Process each Story independently.
- **Reality.** `loop` in `workflow` mode, batch size 1, `loopItemFailure: continue`, 100 items, 1 h. A `loopItemFailure` of `continue` is honoured only for 400/404/409/422 or `validation`; 401/403/408/429/499, quota/capacity/request, timeout and configuration errors stop the whole loop (E-3). Body steps sequential (`maxParallel: 1`).
- **Verdict.** Partly: the policy in the template (`continue`) reads as "one Story's failure won't stop the Sprint", but a transient provider or timeout failure does stop it.
- **Gaps.** **SA-7** Template text and UI ("Record failure and continue") imply broader isolation than the code provides. **SA-8** No concurrency and no per-Story timeout; one slow Story can consume the remaining deadline.
- **Improve.** Retry-then-continue for transient pre-dispatch failures; per-item timeout budget; optional 2–3 Story concurrency once model and TestEngine capacity are governed (E-2).

### S3 Story Assurance
- **Intent.** "Assess each selected Story and identify actionable acceptance and coverage gaps"; guidance for the next node ("Give the next Test Case generation node clear coverage priorities without rewriting the saved Story").
- **Reality.** Reloads the Story, builds a deterministic baseline (`buildStoryAssuranceAnalysis`), asks the model for an assurance review, merges them, stores `story_assurance` in the Story packet. Recoverable model failures yield `verification: needs_input` and the pipeline continues. The generator receives the assurance (`story_assurance`, limitations) as *context text* in `taskContext`.
- **Verdict.** Partly. It informs the generator; it does not *gate* or *steer* it structurally.
- **Gaps.** **SA-9** Findings are free-text context, not structured instructions. The generator cannot be told "cover criterion 3 negatively; skip criterion 5 (ambiguous)". **SA-10** An ambiguous or untestable Story still proceeds to generation (the generator may "identify input gaps" but nothing stops wasted calls). **SA-11** The assurance does not produce questions for the Story owner or write comments back (action nodes missing, N-12/P2-3 in the companion).
- **Improve.** Output a typed **coverage plan**: `[{criterion_id, text, testability: clear|ambiguous|untestable, priorities, suggested_case_types, questions[]}]`. The generator consumes the plan (cover `clear`; ask for clarification on `ambiguous`; skip `untestable` with reason). An optional gate: stop the Story with `needs_clarification` and propose a comment draft to the Story owner.

### S4 Test Case Generator
- **Intent.** "Author positive end-to-end Test Cases with detailed steps and required test data."
- **Reality.** Calls `previewRequirementsTestCases` with the Story, `max_cases` (default 5, max 10), authoring mode (structured or Gherkin) and the assurance context; validates drafts (`assertDrafts`: unique `client_id`, exactly one `requirement_ids` equal to the Story id, count ≤ max); declares parameters with `@t.name`; API steps keep request and assertions together. Then, in automatic publication, saves each draft as a manual Test Case.
- **Verdict.** Partly: strong traceability, weak coverage logic.
- **Gaps.** **SA-12** *Coverage by count, not by criteria.* Five distinct cases are requested regardless of how many acceptance criteria exist; no mapping from criterion → case is stored (the quality graph exists elsewhere in the product but is not fed here). **SA-13** *Existing coverage ignored* (I-3). **SA-14** Positive end-to-end by default; negative and boundary cases only if the author changes instructions. For automation value this is often reversed (the stable, repeatable, high-risk checks). **SA-15** Cases are saved to the Library *before* quality assurance and data readiness are known; low-quality cases then appear as Draft/Review pending in the Library (reviewers see noise). Only `case_assurance` later reveals problems. **SA-16** Both the generator (`maxCasesPerStory`, 1–10) and the inner case loop (`loopMaxIterations` 10 in the template) are capped at 10, and the template makes the two numbers independent settings that must stay aligned by hand.
- **Improve.** Generate against the **coverage plan** and the list of **existing linked cases** (reuse, extend or skip); output `criterion_to_case` mapping; per-case `intent` (positive, negative, boundary, security, accessibility) and `automation_suitability` score; publish to the Library only after Case QA passes, or publish as `Draft · hidden until QA` with a Library filter; make count adaptive (`min(max, criteria × factor)`).

### S5 For each Test Case
- **Intent.** Run QA, data, automation for exactly one case, keeping each result bound to that case.
- **Reality.** Loop over `input.0.cases` (`loopMaxIterations: 10`, batch 1); the case packet binds by `client_id` and a content fingerprint, rejecting positional trust.
- **Verdict.** Meets (the lineage binding is a good design).
- **Gaps.** **SA-17** Sequential only (E-2). **SA-18** A per-case failure keeps the packet but the three nodes inside are all-or-nothing per case: if QA fails recoverably, data and automation are skipped (by design) but nothing proposes the *fix path* ("revise the case and re-run from QA").
- **Improve.** Per-case state machine (`drafted → assessed → data_ready → built → verified → accepted`) shown in the outcome view; a "re-run from stage" action per case that reuses prior receipts.

### S6 Test Case Quality Assurance
- **Intent.** "Assess generated cases for quality, evidence and automation readiness"; judge readiness for code generation separately from the case's quality.
- **Reality.** `reviewArtifact({artifactType:'test-case', assessAutomationReadiness:true, linkedEvidence:[Story]})` per case; result stored with `case_fingerprint`; `verification.status === 'passed'` is the gate for data and automation; recoverable failures are recorded as `needs_input` with `case_assurance_failures`.
- **Verdict.** Partly: right placement and a good fingerprint check; the gate is binary.
- **Gaps.** **SA-19** Binary gate: `passed` vs everything else. A case with one minor finding and a case with an unresolvable ambiguity are treated alike by the next node (the automation node uses `readinessPolicy: verify-inputs` by default, which then re-checks inputs itself). **SA-20** The assurance model reviews the draft against the Story and itself; it has not seen the application (no live evidence), so "automation readiness" is a judgement about *documents*. **SA-21** The review result is not editable in the workflow: to fix a case the user must leave to the Library and the run is stale (`TEST_CASE_ASSURANCE_STALE`) for that case.
- **Improve.** Tri-state gate with reasons: `ready`, `ready_with_warnings` (continue and carry warnings), `blocked` (stop with fix path); allow *auto-revise once* (the assurance returns concrete edits, the generator applies them, QA re-runs) behind a setting; give QA the Environment's page inventory when available (Automation Memory, see 28 Nov doc) so readiness reflects the app.

### S7 Test Data Generator
- **Intent.** "Maps authorized datasets and prepares reviewed synthetic inputs for the selected case's referenced parameters."
- **Reality.** Requires a verified case (else `needs_input`); `source: synthetic | dataset`; honours explicit case values including intentional blanks; checks every dataset row for required columns; never generates credentials; says explicitly that synthetic values do not prove a fixture exists; stores `test_data_by_case[client_id]` (parameter bindings, private names, sources, revision).
- **Verdict.** Partly.
- **Gaps.** **SA-22** *Fixtures are the real blocker* (accounts, records, permissions) and the node can only report them as gaps. **SA-23** Synthetic default means every run proposes new data rather than reusing the project's Test Data Sets; dataset mode needs a manual `testDataSetId` per workflow, not a per-case match (the node itself maps "the Test Data Set linked to the case or selected on the node"; there is no *suggest the best dataset* step). **SA-24** The result is a proposal inside the packet; accepting the automation later still requires the user to review parameters in the Library.
- **Improve.** *Fixture checks* before build: a lightweight probe node that tries the declared preconditions (log in with the supplied account reference, fetch a known record) and records `fixture_status`; *dataset matching* by parameter signature across the project's Test Data Sets; produce a reusable Test Data Set draft for review instead of per-case embedded values.

### S8 Automation Build Agent — see section 6 (web, API, mixed)
- **Hand-off in.** Verified assessment, case steps, prepared data, Environment/Start URL, credentials (protected Basic), runtime (`auto|web|api`), browser mode, verification mode, readiness policy.
- **Hand-off out.** `automation_by_case[client_id]` (instructions, source, validation, execution_evidence, verification) or `automation_input_required` or `automation_failures`; plus a saved Library automation case with `unverified`.
- **Verdict.** Partly (Web), Does not (API verification) — details in section 6.

### S9 Output and Library publication
- **Intent.** "Show saved Library cases, automation outcomes and missing inputs."
- **Reality.** `Output` returns input + reviews + `automation_counts {verified, unverified, failed, needs_input}` + `iteration_failures`. The run view (`WorkflowSprintDrafts`) renders per Story an accordion with: Story assurance, generation, per-case: description/steps, test data, assurance, automation readiness, automation draft sections, accept/save actions and links.
- **Verdict.** Partly.
- **Gaps.** **SA-25** No overall result table or next-action summary (retry failed, review N cases, supply data X). **SA-26** The accordion shows internals (assurance metrics, `verification receipt`) before the decision the reviewer needs. **SA-27** Terminal status `needs_review` appears whenever any item needs attention; a Sprint with 40 healthy cases and 1 blocked case looks the same as a total failure at list level (inferred from `limited` logic: any `needsAttention` yields `needs_review`). **SA-28** `verification: passed` on unexecuted automation (generate-only) reads as success (see 4.1).
- **Improve.** Results table (Story × case × stage state), roll-up (counts by outcome), top blockers with one-click actions, reviewer queue sorted by value; rename `verification` for build output to `contract_validation` and reserve `verification` for execution.

### 4.1 Status vocabulary conflicts
| Label | Where | What it really means | Proposed |
|---|---|---|---|
| `verification.status: passed` | native task metadata for automation | The generated contract is complete; no run occurred (`limitations: A passing Test Engine run is required`) | `contract_validation: passed` |
| `verification_status: unverified` | automation draft | Not executed | keep; show with an icon |
| `verified` | draft with `verification_id` and `passed` | Ran in TestEngine once | `executed_pass` with run id and date |
| `needs_input` | many | Missing data, failed stage, unconfirmed browser outcome, or unexecuted draft when verification was requested but unsupported | split into `needs_data`, `needs_decision`, `needs_environment`, `needs_execution` |

## 5. End-to-end behaviour

### 5.1 What a default run produces
Template defaults: browser mode `read_only` (inspects the entry page, no actions), verification `generate_only`, test data `synthetic`, readiness `verify-inputs`, automation source `sprint`, publication `automatic`. The run therefore saves manual cases and *unexecuted* automation drafts. Quality of the automation depends on what a read-only look at the start page revealed. (V-code)

### 5.2 Time and capacity (illustrative)
- Budget formula (code): `capacity = min(loopMaxIterations, floor(100 / batchesPerStory), floor(1000 / executionsPerStory))`. With 5 cases per Story: batches per Story = 1 + 5 = 6 → 16 Stories; node executions per Story = 3 + 5×3 = 18 → 55; capacity **16 Stories**. With 10 cases: batches 11 → 9 Stories.
- Wall clock (assumptions, to be replaced by measurement): assurance 30 s, generation 45 s, per case QA 25 s + data 15 s + build 2–6 min. Per Story with 5 cases ≈ 16–36 min. The deadline ceiling is 60 min, so **1–3 Stories per run** fit before the deadline, not 16. The 24 Nov sample shows a failing build alone took up to 6 min 53 s.
- Because everything is serial and exclusive, the run is dominated by build time. Parallel case builds (E-2) and splitting the run per Story are the two real fixes.

### 5.3 Failure cascade
| Event | Today | Impact |
|---|---|---|
| Provider 429/503 on Story 3 | `continue` not honoured; loop stops; run `failed`/`needs_review` | Stories 4–N produce nothing |
| Case QA recoverable failure | Case marked `needs_input`; data and automation skipped | Case remains a Draft with a gap record |
| Environment unreachable | Preflight can catch a missing Start URL or engine; some cases fail mid-run with `AUTOMATION_BROWSER_*` | Possibly many cases fail the same way; run continues per policy |
| Uncertain browser effect | `outcome_unknown` → node stops; reconciliation required | Correctly safe; needs an operator before re-run |
| Story changed during run | `409 Start a new run` | Correct; restart is whole-run (E-12) |
| Worker restart | Temporal resume re-enters the loop; completed items reused only with verified receipts | Safe but coarse |

### 5.4 Idempotency and duplicates
- Publication receipts prevent duplicate saves *within a run* and on replays (idempotent per run/node/case/kind).
- **Across runs** there is no dedupe: a second run over the same Sprint can create a second set of Draft cases (inferred, see I-3). **SA-29** Add a *content fingerprint* match against existing Story-linked cases and propose link/merge/skip.

### 5.5 SpecToScript variant
Adds a repository branch (object repository agent, API test discovery, curator, merge, `chooseInput` barrier) in parallel (`max_parallel_nodes: 3`) before the Story loop; sets automation browser mode `read_only`. Gaps: **SA-30** the "barrier" is a Merge `chooseInput` of input 1 that *discards* the repository result for the loop (the repository findings reach the generator through other context paths, not through the loop input; verify wiring), and **SA-31** findings are not saved as Objects or API cases (no action nodes).

## 6. Manual case → automation: how mature is the conversion?

### 6.1 Pipeline
```text
Manual case (steps | Gherkin) ─► resolve runtime (auto | web | api; mixed allowed)
   ─► resolve inputs: Environment base URL → node URL → trigger URL → single URL in Story text;
      credentials (protected Basic) → t.username / t.password;  r.* bound from Environment variables
   ─► data: dataset or synthetic; fill gaps only where authored value is absent or [Missing:…]
   ─► gap checks: unmet parameters, circular references, missing context → automation_input_required
   ─► build (previewAutomationDraft):
        web section → Playwright MCP planner/generator (perform_steps | read_only | offline)
        api section → one native request JSON generated from the authored spec (no call made)
   ─► validate: complete native contract; sections/ids/order/text preserved (preservesSections)
   ─► verify (optional): all-web cases only, Perform steps + Test Environment; verify | verify_repair | verify_cli
   ─► save as Library automation case: unverified | verified; requires_test_run
```

### 6.2 Web Automation Agent
**Strengths (V-code):** authored assertions preserved (`preservesSections` compares action and expected result text exactly per step); live browser grounding with three modes; host-masked pixels only; uncertain browser effects stop with an operation receipt; protected parameters kept as scoped references; story-embedded URL only if exactly one valid URL; credentials never in URL; section-level progress and checkpoint resume.

**Gaps:**
| # | Gap | Evidence | Effect |
|---|---|---|---|
| WA-1 | **Verification off by default and limited to all-web cases** | `automationVerificationMode` default `generate_only`; `caseRuntime`: verification only `interactive && nativeSteps.every(web)` | Default output is never executed. Mixed web+API cases never verify. |
| WA-2 | **Verification requires `perform_steps` and a Test Environment** | `validateNodeOptions` | `read_only` (template default) cannot verify; users must opt into mutating the app. |
| WA-3 | **Expected-result coverage uses a narrow English classifier** | [automationExpectedResultCoverage.js](../../services/automation/backend/lib/build/automationExpectedResultCoverage.js): "deliberately narrow English classifier ... Other phrasing/languages remain subject to semantic review" | Non-English or differently phrased assertions rely on model review only. |
| WA-4 | **Assertion strength is judged by regex plus model, not by a mutation check** | same | A script can assert something weak (element visible) and pass coverage. No negative check that the assertion fails when the app is wrong. |
| WA-5 | **Single-pass per case with no cross-case learning** | Each case starts its own browser session (28 Nov B-F4) | The same login/navigation is rediscovered per case; slow and inconsistent. |
| WA-6 | **Mobile and tab/dialog/popup flows** | 28 Nov B-F2/B-F3: tab and dialog operations rejected in the build contract | Common web flows (OAuth popups, file download/upload) can't be converted. |
| WA-7 | **Fixture problems surface late** | S7 synthetic data cannot prove fixtures; build fails mid-run | The loop spends minutes per case before discovering the account doesn't exist. |
| WA-8 | **Object repository use is evidence, not binding** | `automationRepositoryUsage`, locator identity files | Generated scripts may duplicate locators instead of referencing shared objects. |
| WA-9 | **No determinism or flake check** | `verify` runs once | A flaky pass is saved as `verified`. |
| WA-10 | **Failure feedback to the manual case** | `automation_input_required` lists gaps | The workflow cannot propose the specific case edit that would unblock (fix path). |

### 6.3 API Automation Agent
**Strengths:** native `api_request` JSON with method, endpoint, headers, body, assertions; the generator is limited to *exactly one request per authored section*, three proposal attempts with feedback, private values must be scoped references; assertion operators `eq/ne/exists/contains/lt/lte/gt/gte`; extended assertions: JSON Schema (AJV strict), header present, body not contains, response time; capture bindings between sections (`prior_api_captures`) available as references only.

**Gaps:**
| # | Gap | Evidence | Effect |
|---|---|---|---|
| API-1 | **No request is ever executed during the build** | `generateApiSection`: "without making a request to the application" | Endpoint, auth and schema correctness are unproven; the assertion set is only as good as the manual case text. |
| API-2 | **Never verified in the workflow** | `validateNodeOptions`: `runtime === 'api'` ⇒ `verificationMode: 'generate_only'`; `caseRuntime`: verification only for web | API-only cases always `unverified`; mixed cases also `generate_only`. |
| API-3 | **Contract sources are not consulted systematically** | Repository agent (`api_tests`) produces `findings.test_cases` in SpecToScript only; the build uses `configuredContract` from supplied context | Generators guess when no OpenAPI is attached; Story-embedded contracts are read opportunistically. |
| API-4 | **Authentication models** | Protected credential supports HTTP Basic only (`authType === 'basic'`) | Bearer/OAuth/API-key flows need manual parameters. |
| API-5 | **Data-dependent chains** | Captures are references; no values at build time | Cannot validate chained flows (create → read → delete) until run time. |
| API-6 | **Negative/contract tests** | Generator produces what the case authors; no systematic negative set | Coverage mirrors case author. |
| API-7 | **Response assertions strength** | JSON equality by `JSON.stringify` | Key order sensitivity risk; no tolerant numeric/array comparisons (inferred from `compare`). |
| API-8 | **API cases need web steps rejected** | `API Automation Agent requires a manual case with API steps only` | Mixed cases must use `auto`; the explicit API/web nodes are misaligned with real cases. |

### 6.4 Mixed cases
Mixed web+API cases are legal under `auto`. They build both parts but **never verify** (no `every(web)`), and `automationRuntime: 'web'` fails when any step is non-web/api. **WA-11** The common real-world scenario (UI action + API assertion, or API setup + UI check) is the least verified path.

### 6.5 Intent accuracy of the conversion
| Question | Answer |
|---|---|
| Does the converted automation preserve the case's authored intent? | Structurally yes (text and order preserved, assertions coverage-checked); semantically not proven until executed. |
| Does it use the correct application elements? | Web: when `read_only`/`perform_steps` is used, grounded in the live app; offline mode is not. API: grounded in text only. |
| Does it use the right data and accounts? | Parameters are bound and checked for missing values; fixture existence is unproven. |
| Will it pass on first run? | Unknown: no execution in default mode. |
| Is it maintainable? | Saved as a Library automation case linked to the manual case; repair loop exists outside the workflow (28 Nov R-*). |

## 7. Component-by-component redesign

Each component states **Contract (target)**, **Changes**, **Acceptance**. Contracts are proposals; names are illustrative.

### C1 Sprint scope and run plan
- **Contract.** Input `{sprint_id, scope: {status[], labels[], coverage: all|uncovered|changed_since}, depth: assess|draft|draft_data|automate|automate_verify, environment_id, llm_id, max_cases}`; output `run_plan: {stories, est_calls, est_minutes, blockers[], warnings[]}`.
- **Changes.** Launch dialog replaces five inspector hops; blockers as links to the missing setting.
- **Acceptance.** A new user launches "Draft + automation + verify" for 3 Stories in under 3 minutes with zero JSON edits.

### C2 Get Stories (Product data node)
- **Changes.** One node, session auth, filters, partitioning; typed output `Story[]` with `{id, revision, title, display_id, criteria[], links}`.
- **Acceptance.** A 120-Story Sprint runs as 2 partitions; repeated runs skip covered Stories when asked.

### C3 Story Assurance → Coverage plan
- **Contract (target).** `coverage_plan: {story_id, revision, criteria:[{id,text,testability,priority,case_types[],questions[]}], risks[], blockers[]}`.
- **Changes.** The assurance emits the plan; generator and later nodes read the plan, not prose; optional `needs_clarification` outcome with a draft comment to the Story owner (approval node).
- **Acceptance.** For a Story with 6 criteria (1 ambiguous), the generator produces cases mapped to 5 criteria and a question for the 6th; the mapping is visible in the Library traceability.

### C4 Test Case Generator → Coverage-driven generator
- **Changes.** Inputs: coverage plan, existing linked cases, authoring mode, automation intent; outputs: `cases[]` with `covers: [criterion_id]`, `intent`, `automation_suitability`, `dedupe: {match_case_id?, action: new|link|extend}`; publish only after QA or as hidden drafts.
- **Acceptance.** Re-running on an unchanged Sprint creates **0** new cases (linked or skipped); each accepted case lists the criteria it covers.

### C5 Case loop and per-case state machine
- **Changes.** Loop concurrency option; state machine per case with *re-run from stage*; per-case time budget; stage results in one `case_record` with history.
- **Acceptance.** Failing case 3 of 5 at the build stage does not block cases 4–5; re-running only case 3's build reuses its QA and data receipts.

### C6 Case QA → Tri-state readiness with auto-revise
- **Contract.** `readiness: ready | ready_with_warnings | blocked`, `edits[]` (suggested step/expectation changes), `automation_suitability`.
- **Changes.** Optional auto-revise once; QA reads Environment page inventory when available.
- **Acceptance.** 80 % of `blocked` reasons are actionable edits shown beside the case; no case is blocked for a reason the system could fix itself.

### C7 Test Data → Fixture-aware data
- **Contract.** `data_plan: {dataset_id?, bindings, synthetic_values, fixtures:[{name, kind, status: verified|unverified|missing, probe?}]}`.
- **Changes.** Dataset suggestion by parameter signature; fixture probe (login with supplied account reference, fetch known record) before build; emit a reviewable Test Data Set draft.
- **Acceptance.** A missing login account is reported at the data stage in < 30 s, not after a 5-minute build.

### C8 Automation Build — Web
- **Changes.** (1) Default `verify` where an Environment and credentials exist (opt-out, not opt-in). (2) Flake check (re-run once on pass). (3) Session reuse across cases in a Story (shared login). (4) Assertion strength proof: run a negative probe for key assertions where safe (e.g., assert against a known wrong value must fail). (5) Language-neutral expectation coverage (model-first with deterministic checks, English classifier demoted to an extra signal). (6) Support tab/dialog/popup operations in the contract. (7) Bind Object Repository entries rather than duplicating locators.
- **Acceptance.** On a golden suite of 20 cases across 3 apps: ≥ 70 % verified on first run, 0 weak-assertion passes in the mutation probe, ≥ 40 % less build time per Story from session reuse.

### C9 Automation Build — API
- **Changes.** (1) Contract resolver: OpenAPI/Swagger source from the repository agent, Story text, or pasted spec, chosen by a rule and shown. (2) **Probe/execute step** in verify mode: send the generated request in the selected environment (with idempotency and a safe-method default) and check assertions and schema. (3) Auth: Bearer, API key, OAuth client credentials as protected credentials. (4) Negative test generator from the contract (missing field, wrong type, boundary) as optional cases. (5) Tolerant comparators (order-insensitive objects, numeric tolerance, array contains/any/all).
- **Acceptance.** API-only cases are verified by default when an Environment exists; for a documented endpoint the generator never produces a request that fails contract validation.

### C10 Mixed cases and mobile
- **Changes.** Verify mixed cases by running API setup first then browser steps; extend to mobile once the Appium inspector exists (28 Nov plan).
- **Acceptance.** UI+API cases verified at the same rate as web-only.

### C11 Verification and repair stage
- **Contract.** New workflow tasks `automation-verify` and `automation-repair` (28 Nov doc): input a draft id, output run receipt or repair proposal with tier (0–3).
- **Changes.** Optional stage after Build: run → if fail triage (locator, timing, data, environment, product defect) → one bounded repair → re-run.
- **Acceptance.** A flaky locator failure is repaired and verified without human input; a product defect is reported with evidence, not "fixed".

### C12 Publication and acceptance
- **Changes.** Publish manual cases after QA; automation as `unverified` or `verified` with run link; reviewer queue ordered by value and risk; bulk accept for verified items; accept-with-edit.
- **Acceptance.** A reviewer clears 10 verified cases in under 5 minutes.

### C13 Result and outcome view
- **Contract.** `result: {criteria_before, criteria_after, cases:{new, linked, skipped}, automation:{executed_pass, executed_fail, unverified, blocked}, blockers[], cost, duration}`; table of Story × case × stage; next actions.
- **Acceptance.** The result answers *"Is this Sprint covered, what needs me, how much did it cost?"* without opening an accordion.

### C14 Orchestration (engine support required)
- Independent failure, retry, concurrency, durable waits, approval (companion E-2, E-3, E-7, E-11); item-level resume (E-12); typed ports (E-5).

## 8. Sprint Automator v2 (target graph)

```text
Trigger (typed form: Sprint, scope, depth, environment)
 ├─ Get Stories (filtered, partitioned)
 ├─ [parallel] Get existing cases for Sprint ─┐
 └─ For each Story (concurrency 2, retry transient, continue on item failure)
      ├─ Story Assurance → coverage_plan
      ├─ Gate: ambiguity? → (approval) Ask Story owner  [optional]
      ├─ Test Case Generator (plan + existing) → cases[] (new|link|extend)
      └─ For each case (concurrency 2–3)
           ├─ Case QA → ready | warnings | blocked(+edits)  ── blocked → Result (fix path)
           ├─ Data + fixture probe → ready | missing fixture ── missing → Result
           ├─ Build (web | api | mixed)
           ├─ Verify (default on when environment exists) ── fail → Triage → Repair(1) → Verify
           └─ Publish (Library) → case_record
 └─ Result (criteria coverage, cases, automation, blockers, cost, next actions)
```

## 9. Roadmap

| Phase | Scope | Exit criteria |
|---|---|---|
| **P0 — 1–2 weeks** | Re-measure live (section 10); rename status vocabulary (4.1); clarify template copy about `continue`; run-plan preview with capacity and blockers; Output counts → results table; document defaults ("read_only, generate_only") in the template description | A user can tell before launching what will and will not be executed; no label says `passed` for unexecuted code |
| **P1 — 1 quarter** | Coverage plan contract (C3); existing-case awareness and dedupe (C4); tri-state QA (C6); verification on by default with environment (C8.1) and flake check; retry for transient failures (E-3); per-item timeout; results table (C13) | Re-run creates 0 duplicate cases; ≥ 60 % of web drafts verified on first run on the golden suite |
| **P2 — next quarter** | API probe/verify and auth models (C9); session reuse (C8.3); fixture probe (C7); concurrency for case loops (E-2); verify/repair stage (C11); approval node (E-11) | A 10-Story Sprint completes within 60 min with concurrency; API-only cases verified by default |
| **P3 — later** | Mixed/mobile verification (C10); mutation probe for assertion strength; criteria-level coverage dashboard; per-Story sub-workflows and incremental Sprint re-runs | Coverage delta reported per Sprint; weak-assertion pass rate 0 on golden suite |

## 10. Measures and test plan

| Measure | How | Target |
|---|---|---|
| First-run verified rate (web, API, mixed) | Golden suite: 20 manual cases × 3 apps incl. an OpenAPI service; run daily on the fixture environment | Web ≥ 70 %, API ≥ 80 %, mixed ≥ 60 % |
| Duplicate cases on re-run | Run the same Sprint twice | 0 |
| Criteria coverage delta | Quality graph before/after | ≥ +30 % on uncovered criteria |
| Wall-clock per Story | Run telemetry | ≤ 10 min with concurrency 2–3 |
| Blocked-cause distribution | Group `needs_*` reasons | Environment and data causes detected before build in ≥ 90 % |
| Reviewer time per accepted case | Accept-flow timing | < 30 s for verified cases |

**First action (one day):** re-run the Sprint Automator on the *amazon* fixture project and one healthy project with browser modes `read_only` and `perform_steps`, verification `generate_only` and `verify`, 3 Stories × 3 cases. Record per-stage time, model calls, outcome and reason for every non-success. This replaces the illustrative arithmetic in 5.2 and confirms or corrects the failure distribution after the 28 Nov change.

Tests per component: schema contract tests for coverage plan, case record and result; dedupe fixtures (same Story twice, edited Story); property tests for the per-case state machine; deterministic fakes for the model and TestEngine; golden-suite end-to-end run in CI nightly; mutation probe unit tests; Temporal replay tests for item-level resume.

## 11. Decisions and risks

| # | Decision | Recommendation |
|---|---|---|
| D1 | Default verification on when an Environment exists? | Yes, with a visible "runs against <environment>" notice and per-environment safety (read-only environments for destructive cases). |
| D2 | Publish manual cases before or after Case QA? | After QA (or hidden drafts) to keep the Library clean. |
| D3 | Auto-revise failed cases? | Once, behind a setting; always show the diff. |
| D4 | API verification against production-like environments | Require an explicit environment flag `safe_for_write_probes`; default GET-only probes otherwise. |
| D5 | Where does intent v2 live? | In the template's trigger form and the Result contract, so it is measurable. |
| Risk | Concurrency with shared browser sessions and accounts | Session pools per environment; one account per concurrent case or serialised by account. |
| Risk | Verification mutating data | Environment flags, idempotent setup, teardown steps, run in isolated data (28 Nov Tier model). |

## 12. Evidence index

| Claim | Source |
|---|---|
| Template wiring, defaults, settings | [workflowTemplates.ts](../../services/agentic/frontend/workflows/workflowTemplates.ts), [sprintAutomatorInput.ts](../../services/agentic/frontend/workflows/sprintAutomatorInput.ts) |
| Native task contracts and prompts | [workflowNativeTasks.json](../../services/agentic/shared/workflowNativeTasks.json) |
| Story packet pipeline, case-scoped tasks, gates, outputs | [artifactTasks.js](../../services/agentic/backend/workflows/artifactTasks.js) (case-scoped: lines 360-575; legacy per-Story automation loop: 860-940) |
| Automation inputs, runtime selection, verification rules | [automationNodeInputs.js](../../services/agentic/backend/workflows/automationNodeInputs.js) |
| Result semantics (`verified`, `needsExecutionReview`) | [automationResult.js](../../services/agentic/backend/workflows/automationResult.js) |
| Manual-case source path and acceptance | [manualAutomationTask.js](../../services/agentic/backend/workflows/manualAutomationTask.js), [acceptDraft.js](../../services/agentic/backend/workflows/acceptDraft.js) |
| Test data | [testDataGenerator.js](../../services/agentic/backend/workflows/testDataGenerator.js) |
| Loop budget and capacity | [workflowLoopBudget.js](../../services/agentic/backend/workflows/workflowLoopBudget.js), [workflowLoopLimits.js](../../services/agentic/backend/workflows/workflowLoopLimits.js) |
| Loop item failure rule | [agenticWorkflowExecution.service.js:433](../../services/agentic/backend/services/agenticWorkflowExecution.service.js#L433) |
| Template migration | [sprintWorkflowMigration.js](../../services/agentic/backend/workflows/sprintWorkflowMigration.js), [sprintPipeline.js](../../services/agentic/backend/workflows/sprintPipeline.js) |
| API section generator and assertions | [automationApiProgram.js](../../services/automation/backend/lib/build/automationApiProgram.js), [automationApiAssertions.js](../../services/automation/backend/lib/build/automationApiAssertions.js) |
| Expected-result coverage classifier | [automationExpectedResultCoverage.js](../../services/automation/backend/lib/build/automationExpectedResultCoverage.js) |
| Outcome view | [WorkflowSprintDrafts.tsx](../../services/agentic/frontend/workflows/WorkflowSprintDrafts.tsx), [WorkflowExecutionView.tsx](../../services/agentic/frontend/workflows/WorkflowExecutionView.tsx), [WorkflowLibraryReviewActions.tsx](../../services/agentic/frontend/workflows/WorkflowLibraryReviewActions.tsx) |

## 13. Not verified

- No run was started. Throughput numbers in 5.2 are illustrative; failure distributions are from 24 Nov.
- Existing-case awareness in generation is inferred from the call arguments; `previewRequirementsTestCases` internals and the "smart context" it may add were not read.
- SpecToScript's use of repository findings after the `chooseInput` barrier is read from the template wiring; confirm in a run.
- Generated code quality (selectors, waits, assertions) was not sampled.
- Whether the Web agent supports session reuse inside a loop item was not checked beyond the 28 Nov findings.
