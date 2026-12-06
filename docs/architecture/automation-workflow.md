# Automation authoring and execution

An automation case is an ordered behavior plan with an implementation for each step. Manual cases and stories remain the coverage sources. Agent generation, recording and keyword/code authoring all update that plan; suites and runs execute its saved version.

## Runtime contract

| Test type | Conventional implementation | Automation agent | Evidence |
| --- | --- | --- | --- |
| Web | Playwright JavaScript, browser keywords, local/remote recording | Uses a Playwright-backed MCP browser to observe the application, select tools and generate code | Awaited operation outcomes and source lines, assertion failures, screenshots, trace and video according to policy |
| API | Structured HTTP requests, authentication, assertions and response captures | Builds the request contract from manual behavior, stories and supplied API context | Request/response details, duration, assertions and captured values |
| Android | Appium / UiAutomator2 keywords and driver code; device recording | Generates native code from supplied selectors and recordings | Step outcomes and configured failure screenshots |
| iOS | Appium / XCUITest keywords and driver code; device recording | Generates native code from supplied selectors and recordings | Step outcomes and configured failure screenshots |

Playwright is the primary Web runtime; the existing Selenium provider remains selectable. A shared envelope and parameter context coordinate mixed API/Web/native plans. Native apps need Appium drivers and a connected device, simulator, emulator or device-cloud connection. Configure `MOBILE_ENGINE_URL`, matching `MOBILE_ENGINE_SHARED_SECRET` values and a reachable Appium endpoint; XCUITest requires a macOS Appium host. Browser MCP cannot inspect native app controls. This follows the platform distinction in the [Appium driver documentation](https://appium.io/docs/en/2.3/ecosystem/drivers/).

Automation Build uses the pinned Microsoft Playwright MCP package through the authenticated TestEngine transport at `/api/v1/automation/playwright-mcp` or the paired-browser bridge. The configured LLM selects tools from the admitted upstream catalog. Playwright MCP returns structured DOM and accessibility observations and native action source. [Playwright MCP](https://github.com/microsoft/playwright-mcp)

## Workspace

1. **Details:** case identity, manual coverage, stories, modules, suites and data-set links.
2. **Plan:** preconditions and ordered steps, expected outcomes, runtime, keywords or source, local groups and shared groups.
3. **Test Data:** case, suite and run parameters; selected data rows become execution iterations.
4. **Before / After:** setup and teardown saved with the case and frozen into direct, suite and scheduled runs. Reruns reuse the frozen links, source and data. Each source keeps its own parameter and dataset policy.
5. **Build tools:** “Build with automation agent” and recording. Optional instructions augment the saved behavior; the user need not repeat the manual case.
6. **Objects:** fields owned by or directly referenced from this case. The application-wide repository remains available separately for reuse and inspection.
7. **Runs:** attempts, outcomes, code-operation details, hook results and permission-controlled evidence.

Execution setup stays collapsed until needed. Platform-specific controls avoid offering browser recording for API-only or native-only plans. Mobile navigation keeps the selected tab visible. Repository inspection supports attribute composition, parent scope and explicit match index; changing a locator invalidates its earlier validation.

## Build handoff

The backend assembles saved actions and expected results, source manual cases, accessible linked and related stories (including acceptance criteria and specifications), repository objects, groups, knowledge, selected execution configuration/environment, scoped data and user guidance. Both feature availability and permissions govern optional evidence. Context is bounded; it is not an unlimited export of project content.

For Web, the build opens an isolated browser session and provides tool schemas and observations to the configured LLM. Navigation stays within the configured application origin and follows existing private-network policy. **Perform steps in browser** enables interaction; **Generate source only** keeps it disabled. Single and batch builds carry the same option.

The agent develops and saves one section at a time. Final completion requires every section and linked manual step to have a valid implementation/mapping. Runtime changes, duplicate/missing mappings and malformed executable contracts reject completion. Existing code and successfully saved sections survive later failures. Concurrent case changes cause a conflict instead of being overwritten. A generated implementation is ready to review; execution is a separate action that verifies it.

## Automation Build Agent implementation

Browser generation uses the pinned
[Microsoft Playwright MCP](https://github.com/microsoft/playwright-mcp) package.
HelloTest supplies the configured model, authorized specification, scoped data,
interaction policy and durable saves. It does not replace upstream browser tools
with its own action language or DOM planner.

### Entry points and shared generator

```mermaid
flowchart LR
  Case[Automation Case Build] --> Host[Shared domain builder]
  Workflow[Automation Engineer workflow node] --> Host
  HelloMCP[HelloTest MCP build tool] --> Queue[Existing durable job]
  Queue --> Host
  Host --> Input[Authorized current section and scoped inputs]
  Input --> Model[Configured LLM selects native tools]
  Model --> Upstream[Upstream Playwright MCP]
  Upstream --> Browser[Actual browser and native emitted code]
  Browser --> Source[Finalize and validate Playwright source]
  Source --> Wording[Source-preserving readable instructions]
  Wording --> Saved[Source plus hash-bound display mapping]
  Saved --> Run[Local or remote Run with frozen test data]
```

Agent Studio opens the same Case Build workspace from a linked manual case or a
written Web or API intent. The Build Agent streams committed milestones while
it plans, validates and saves sections. The activity receipt links the complete
script for authorized download. For a Web build it can also display the actual
page from the owned browser session.

The workflow node calls `previewAutomationDraft` with the same authoring,
validation and source generation. The `automation-scripts-v1` result returns one
script item per bound manual case. Each item contains case identity, native Web source or structured API
requests with assertions and captures, a portable executable when available, and
the result status needed for review. Execution context carries the evidence and
lineage used by scheduling, acceptance and Sprint Automator publication. [n8n workflow item data](https://docs.n8n.io/build/work-with-data/understand-n8ns-data-structure/)

The saved workflow `automationBrowserMode` selects `perform_steps`, `read_only`
or `offline`. Newly created Build nodes default to `read_only`.
`perform_steps` runs the authored flow through native MCP tools on the selected
environment under the workflow's execution permissions.
`read_only` inspects the entry page without typing or submitting. `offline` opens
no browser. Existing definitions without a mode retain their earlier authority:
`inspectBrowser:false` means offline; otherwise they remain read-only. Hydration,
guidance reset and export retain the selected mode rather than silently granting
interactive actions. All modes return generated source as unverified until a
separate execution passes. Offline source receives the same separate
display-mapping stage. API-only and native-mobile generation use their own
contracts without a browser connection.

Interactive all-Web Case Builds and workflow nodes can explicitly choose
**Run with Playwright Test CLI** on the remote build browser. Verification
replays the built source and scoped data once in fresh Chromium and returns
an independent execution receipt. A paired local browser offers native
verification. The live authoring loop stays on Playwright MCP, with one owner
of the page and its current state. This follows the Playwright generator's
sequence of planning the business action, checking it against the live browser,
retaining its native source, and running the resulting test independently. The
managed actor can use scoped native find results to choose a current target and
generate its Playwright locator in the same browser session. Scoped search results
carry current target evidence within their search scope. [Playwright CLI test generation](https://github.com/microsoft/playwright-cli/blob/main/skills/playwright-cli/references/test-generation.md) · [Playwright MCP and browser CLI](https://playwright.dev/agent-cli/introduction#playwright-cli-vs-mcp) · [Playwright Test Agents](https://playwright.dev/docs/test-agents)

On a workflow Build node, **Run with locator recovery** adds one bounded
locator correction when TestEngine confirms the failed lookup happened before
any interaction and supplies a validated failure snapshot. The rerun uses the
same data, action arguments, and assertions. Its passing receipt covers the
repaired draft and the exported source. A missing rerun receipt requires
reconciliation. The draft still requires normal library acceptance.

### Manual-case workflow evidence

Automation Build and Web Automation use the same builder. The workflow checks
returned section identity, order, action and expected result against the bound
manual case before it offers the draft for review. Saved manual cases pin the
source revision. Sprint builds pin the Story and assessed case identity.

The Test Data Generator resolves references used by the case and records their
source and affected sections. Authored values, including deliberately empty
values, remain available alongside a scoped Test Data Set and configured runtime
inputs. Conflicting case and workflow dataset selections require a correction.
The builder checks the selected dataset revision before dispatch.
Missing fixtures, protected values and expected values identify the referring
sections. Synthetic samples provide input examples for review. Manual Build
offers **Build with available data** to keep untouched missing inputs unresolved
while retaining explicit edits. Web builds apply that input check at the current
section. Validated work before a blocker remains available. The agent can draft
later source from the authored requirements and established evidence with live
verification marked blocked. Authored runtime generators remain runtime
references. Workflow runs configured to require ready data still enforce that
policy before generation.

When executable instructions cannot be validated, an unsaved preview can carry
validated sections, the original pending actions and expected results, and the
named blocker. Workflow review and Sprint Automator preserve this output with
partial or blocked completion. Full-case export and publication require complete
validated coverage. Generated, observed, and verified are separate states.

Workflow results record source validation, live grounding and isolated execution
separately. A browser check during grounding describes what the build observed.
Verification requires a passing execution receipt. Generated drafts remain
available when isolated verification fails, is blocked, or requires a configured
Test Run for a mixed-runtime case. The review shows the authored expected result
alongside generated instructions and the section's browser evidence.

A known stale-reference rejection can trigger one fresh snapshot in the same
session. The next action uses a new decision grounded in that snapshot. A lost
acknowledgement after a state-changing action retains the operation receipt for
reconciliation. The runtime suppresses unchanged repeated reads and keeps the
authoring tool and model budgets bounded. Imported native tasks that omit a
timeout inherit Studio’s default. Isolated verification waits for a unique
match within the operation budget and carries the remaining time into the
action or assertion.

### Upstream testing pattern

The implementation follows the separation documented by
[Playwright Test Agents](https://playwright.dev/docs/test-agents): a plan records
the intended behavior, a generator visits the application and builds source
from performed actions, and test execution establishes whether the saved program
passes. The official
[generator instructions](https://raw.githubusercontent.com/microsoft/playwright/main/packages/playwright/src/agents/playwright-test-generator.agent.md)
use scenario setup, live steps and verifications, then the performed log when
writing a test. HelloTest supplies its existing case/Run fixtures and scoped
data boundary rather than accepting arbitrary repository fixture execution.

An intent-only Case Build now observes the entry page with native navigation and
snapshot calls before asking the LLM to propose manual sections. Planning reuses
the owned browser and receives bounded, redacted entry evidence; later screens
remain unknown until generation visits them. Planning does not submit forms.
Saved manual sections preserve their authored actions and expected results.

| Product concern | Reference behavior and HelloTest contract |
| --- | --- |
| Manual instructions to browser script | Playwright plans retain steps, expected outcomes, and data. mabl uses the linked manual case and acceptance criteria as a specification and exposes progress for review. HelloTest grounds recognized authored targets and action order in native receipts, preserves uncovered intent in the draft, and validates the source mapping. [Playwright Test Agents](https://playwright.dev/docs/test-agents) · [mabl web authoring](https://help.mabl.com/hc/en-us/articles/38361400751380-Agentic-test-authoring-for-web-apps) |
| API flow from a manual case | Postman records each request’s result and passes data between ordered requests. HelloTest checks authored endpoint and response expectations against structured requests. A parameter captured by an earlier request becomes available after that request’s assertions and captures succeed. [Postman collection runs](https://learning.postman.com/docs/tests-and-scripts/running-collections/intro-to-collection-runs/intro-to-collection-runs-overview) |
| Agent progress and reconnect | The Build Agent streams committed section, evidence, and verification updates. Build milestones show the recent phases and retry outcomes. Reconnect and polling continue at the same event cursor. Large pages split into bounded frames. The terminal signal follows the last page. After access is restored, Refresh activity starts a fresh authorized stream. |
| Workflow results and retry | The workflow inspector displays the generated script and its result status. The operation journal retains the whole-case replay policy and the evidence required for recovery. [n8n execution records](https://docs.n8n.io/workflows/executions/all-executions/) · [Temporal Activity idempotency](https://docs.temporal.io/activity-definition#idempotency) |

#### Source intake and generated data

An intent-only Web preview uses the same read-only planner as Case Build. It
reuses the inspected browser session during authorized development and keeps
authored actions, outcomes, and scope. A small set of test-data aliases can
provide a frozen fictional record label, name, note, or non-deliverable email.
Reviewed inputs, intentional blanks, protected values, and prior API captures
retain precedence. This follows the distinction between scenario intent and
environment fixtures in Playwright's planner. [Playwright Test Agents](https://playwright.dev/docs/test-agents)

The API agent can plan ordered requests from an authored brief. API case intake
also accepts Postman collections, cURL, OpenAPI, HAR and HAR ZIP. Postman tests
are translated where the supported static checks and captures express their
intent. HAR archives may include referenced text request bodies. Observed HAR
statuses remain visible for review. A unique opaque identifier observed in an
earlier JSON response can become a capture for a later request to the same API.
OpenAPI contributes supported response schema assertions and explicit links
into documented request parameters. An ambiguous link or unsupported schema
generates a review message. [Postman collection imports](https://learning.postman.com/docs/postman-cli/postman-cli-collections/#postman-collection-import) · [OpenAPI Link Object](https://spec.openapis.org/oas/v3.1.0.html#link-object)

API generation checks that the assertions and captures come from the authored
case or a reviewed contract for the same endpoint. An ambiguous status, an
unproven business outcome, or a capture with no response path identifies what
the case needs for review. Validated sections remain available as a partial
draft when later requirements are blocked.

Captures can read a JSON body path or a non-credential response header. The
next request receives each value only after the preceding assertions and
captures succeed. An explicit path reference is encoded as one URL segment.
The native and standalone runners share this behavior. [Datadog multistep API variables](https://docs.datadoghq.com/synthetics/multistep/#extract-variables-from-the-response)

Sprint Automator and SpecToScript use authorized, revision-pinned Story
attachments as bounded structural API evidence. They carry typed requests and
reviewed outputs through case design, automation, and Library acceptance.
Configured environments supersede an authored browser entry URL. Execution
verification for drafts containing API sections uses a configured Test Run.

The HelloTest MCP domain tool prepares the existing build job. It has no browser
orchestration of its own. HelloTest context MCP remains responsible for authorized
project/Knowledge retrieval, separately from upstream browser MCP.

### Intent resolution: when the case wording and the page differ

A manual case is written in people's words ("Username", "Initiate creation", one step that says "enter the name
and select the ability"). The page says "Email", "Create role" and shows a collapsed group. The host rails stay
exact, because source authority and replay safety depend on them. Intent resolution gives the agent the step a
human tester takes between "exact match" and "fail the case": decide with the model, verify with the host, and
tell the reviewer. Source: `lib/upstream/automationIntentResolution.js`, wired into
`buildWithUpstreamPlaywright` (`intentResolution` option, on by default from `programGeneration.js`).

| Mode | When it runs | What the model decides | What the host verifies |
|---|---|---|---|
| `plan` | Once per section, before its first action, only when an authored label has no exact observed control but a near one exists, or the step bundles several UI actions | `proceed`, `use_equivalent`, `decompose` into granular sub-actions, or `explore` (ranked routes, recorded as hints) | Each chosen control is an observed ref with a name, role and enabled state from the current snapshot |
| `reconcile` | The agent reports a blocker it cannot prove (no failed native check) or an application blocker or outcome mismatch | Is there an observed control with the same purpose? If not, which up to three routes should be tried, best first? | The replaced wording appears in the authored section; opposite meanings (create/delete, save/cancel, sign in/sign out) and destructive targets never qualify; low confidence becomes a question, never a silent substitution |
| `fidelity` | After a section's actions when the step is bundled or performed noticeably more actions than authored | Which authored action has no matching successful action, which control was wrong, which action was extra | Findings are advisory; a skipped or mis-aimed authored action earns exactly one correction turn |

Outcomes:

- `use_equivalent` rewrites the section's authored requirement to the observed control (`authored_target` keeps the
  original wording), clears a native check that failed only because it searched the old wording, and tells the
  actor and the source author which control was matched. The reviewer sees
  `"Username" was matched to the observed textbox "Email" (high confidence)`.
- `decompose` and likely steps are hints for the current section only. Each still needs a fresh observed target and
  none replaces an authored requirement.
- `explore` replaces the old `ask_user`. The agent never hands a question to a person: when no single control is
  certain the model ranks up to three routes (a collapsed navigation group to expand, a tab, a link), the host merges
  them with its own ranking and the agent tries them in order. See "Finding the way when a control is not on the page".
- A blocker the model asserts without a failing check no longer fails the case after three rejected proposals. The
  section degrades to an unverified draft marked `model_asserted`, with every earlier section kept.

Budget and safety: at most 8 intent model calls per build (`maxCalls`), each bounded by 45 seconds and the build
deadline. A model failure, invalid answer or exhausted budget returns "no decision" and the previous behaviour
applies. Provider phase `upstream_intent_resolution` uses buffered, retry-safe requests because no browser action
depends on it. Set `HELLOTEST_AUTOMATION_INTENT_RESOLUTION=off` to disable the feature without a deploy of code.

Owner guidance: text a case owner has added to **Additional guidance** (including answers recorded by earlier builds,
`Section N: <question> Answer: <option>.`) reaches the intent model as `case_guidance`, which resolves the ambiguity when
the answered control is observed and never authorizes an unobserved one. New builds no longer produce questions, so
`needs_decision_rate` falls toward zero as the agent resolves its own gaps. The scorecard reports `intent_adapted_rate` (builds where the agent bridged wording itself)
and `needs_decision_rate` (builds that needed a person) beside the existing build success and repair rates.

Where reviewers see it: progress phases `automation.agent.intent.resolving|resolved|fidelity`, `warnings`, the
bounded `intent_review` list on the case outcome (Build tab activity) and the workflow node output, and the
"Agent decisions" panel next to the node's evidence.

### Finding the way when a control is not on the page

A step such as "Open the project's Sprint list" assumes the tester can find the way. When the page shows no Sprint
control, a person opens the navigation group that most plausibly holds it, looks, and tries the next one. The agent does
the same instead of reporting the step as missing. Source: `lib/upstream/automationRouteAlternatives.js`,
`automationFormCompletion.js`, `automationInputPolicy.js` (`isUiDiscoverable`), wired into `reconcileBlocker` in
`automationUpstreamEngineer.js`.

| Situation | What the agent does | Budget |
|---|---|---|
| The page does not show the next control (application blocker or outcome mismatch) | Ranks routes from the Playwright snapshot: controls that name the target or a synonym (Sprint is Iteration), collapsed groups, navigation tabs and menus, using the authored text, the steps already performed, the page headings and the model's own ranking. Sign out, delete, help and disabled controls are never routes. The actor is told to open the best route, observe, and continue; a route that revealed nothing is never offered again | Three routes per section |
| A submit control stays disabled | Reads the open dialog or form from the snapshot, lists its empty fields (required first; filled, credential-like and outside fields are ignored) and tells the actor to fill them with realistic generated values, then continue. It only acts when a control is actually disabled | Two attempts per section |
| The model asks for "the exact UI control, route or heading" as context | Rejected as discoverable: the agent derives them from the page and the authored case and writes the best-supported locator. Only a mailbox, one-time code, seeded fixture, credential or unconfigured parameter remains a real dependency | Normal completion retry budget |
| A server error or crashed page | Not a navigation problem: no route is tried | none |

When all routes fail the section is still authored as an unverified draft; the case outcome lists `explored_routes` and
`completed_form_fields` (plain text, no refs) and the node shows them under "Routes tried". Nobody is asked to decide.

Partial automation is saved. For a Sprint journey, a build that completed some sections but not all is published to the
Library as an incomplete automation case: completed sections keep their code, pending sections are saved without it, and
the receipt carries `build_verification_status: partial_automation` with `completed_sections` / `total_sections` and no
replay requirement. A case with nothing built has nothing to save.

### Open inputs, synthetic data and real gaps

A build stops only for what a person alone can supply. The same rules apply to the Case Build tab and the Automation Engineer
workflow node because both run the shared engine.

| Kind of input | Who provides it | What a build does |
|---|---|---|
| Credentials, protected values, a fixture or record that must already exist, an exact value the case fixes | A person | Stops that section as an unverified draft and names exactly what to add |
| An ordinary value the case leaves open (name, date, city, quantity, title) | The Test Data step (workflow) as realistic synthetic data | Uses the prepared value |
| A choice the case leaves open (any or the selected project, a list item, a dropdown option, a radio button, a checkbox) | The agent, from the controls it observes | Chooses an enabled, non-placeholder option and records the choice |

- **Synthetic data** (`workflowSyntheticSamples.js`) is shaped by the field and the case: people, emails, phones in the
  reserved range, real cities with their state and country, companies, job titles, product names, `example.com` URLs, amounts,
  and dates. Dates are real calendar dates on or after today (birth dates excepted); a start precedes its end by about two
  weeks and the end is prepared after the start so it can be checked against it. A value the model returns is checked with
  the same rules, and a refused value falls back to a coherent deterministic one. A refused sample is reported as
  `AI_SAMPLE_REJECTED` and does not stop later inputs from asking the model; only a provider failure does. The safety check
  no longer mistakes an ISO date or a timestamp for a telephone number.
- **Build-time admission** (`automationInputPolicy.js`, `automationUpstreamSectionSource.js`): a model report of missing
  input is reduced to real gaps. A parameter the case does not reference is the model's invention and is dropped, a
  parameter that already has a value is dropped, and context about choosing a project, date, name, list item or option is
  dropped. If nothing real remains the section is authored instead of stopped. A `missing_input` blocker about an open choice
  is sent back once as `AUTOMATION_UPSTREAM_OPEN_CHOICE`; a sign-in form, a credential or a fixture is always real.
- **Credentials.** A sign-in wall without credentials reports `r.username` and `r.password` and tells the owner to add the
  `username` and `password` variables (password protected) to the selected Test Environment. When the environment already
  provides them it says to add sign-in steps that use them. The Sprint case generator is told to begin a signed-out journey
  with those steps.
- **Stale readiness.** Case Quality Assurance runs before the Test Data step. It is told that a `[Required: Test Data]`
  placeholder and an open choice are not missing context, and the build brief marks any readiness finding about an input
  the Test Data step has since prepared as resolved (`readiness_resolved_since`).

### What the decision model is given, and what keeps it cheap and recoverable

Each browser decision is made from four things, in this order, and the prompt carries each in a fixed place:

1. **The authored manual case**: `authored_flow` and `current_section` (action and expected result).
2. **The data available**: `parameters` (public values, protected ones only as tokens in `private_parameter_tokens`) and
   `available_inputs`, an inventory of every configured input with its kind (environment, test data), whether it is
   protected and whether this section may use it. The inventory is what lets the model choose instead of reporting a gap.
3. **The page**: current snapshot and recent observations, compacted to the current section.
4. **Authorized setup**: `sign_in_setup`. When the application opens on a sign-in form, the case never signs in, and the
   selected Test Environment supplies `username` and `password`, the environment is the authorization for the first section
   to sign in as its setup. The credentials stay protected tokens, never reach the model or the saved source, and the setup is
   part of that section's native actions. A model that still reports credentials missing is told once that they exist
   (`AUTOMATION_UPSTREAM_SIGN_IN_AVAILABLE`).

`input_decision_contract` states the rule in one place: use a supplied value exactly; use the prepared synthetic value for
an open value; select an observed option for an open choice; report missing input only for credentials, protected values,
fixtures, or exact values the case fixes.

**Recovery ladder.** The build agent corrects itself before it gives up, in this order, each step bounded and reported:

| Situation | What the agent does |
|---|---|
| The page has drawn nothing (an empty snapshot, usual for a single-page app right after navigation or a redirect to `/login`) | Waits 1.2 s, 2.5 s, then 4 s, re-reading the page each time (`automation.agent.page.settling`), and remembers how long the application needed so the next navigation waits that long first. If it is still empty the model is told so (`page_state: blank`), and a blocker reported from an empty page is sent back to look again (`AUTOMATION_UPSTREAM_BLANK_PAGE`, twice at most) because nothing observed supports it |
| A sign-in wall (password field, or a sign-in address on an empty page) and the Test Environment supplies credentials | Authorizes them for the first section and signs in as setup; a model that still says credentials are missing is corrected once |
| A wording difference between the case and the page | Plans, reconciles (an observed equivalent control) or asks one specific question (see Intent resolution) |
| An open choice or value reported as missing input | Sent back once to choose an observed option or use the prepared synthetic value |
| A timeout, a size error or a truncated answer from the model | One retry with a compacted prompt (model governor) |
| A finished section whose actions do not match what the step asked | One correction turn from the fidelity review |

**Tokens.** In a full 8-section build the browser decision phase was about 75% of all model tokens (36 calls of about 9,000
input tokens). The per-turn weight is cut without changing what the model can do: tool schemas keep names, parameters,
enums and requirements with shorter prose (about 20% of that block); the full Story and case brief goes with the first
decision of each section and a digest after it (about 55% of the brief); and rarely needed tools (tabs, dialogs, drag, and
the console, network and screenshot diagnostics) appear only when the section's wording or a failure calls for them and
then stay for the rest of the section so the prompt prefix stays stable. Together this is about 16% of the decision phase
from schemas and brief alone, before tool gating. Mapping of readable instructions is deterministic first; the model is used
only for a section the closed grammar cannot express.

**Model governor** (`automationModelGovernor.js`), one per build:

| Concern | Behaviour |
|---|---|
| Tokens | Every provider response reports usage; it is summed per phase (input, output, cached) and reported as each section completes and in the case outcome (`token_usage`, counts only) |
| Allowance | `HELLOTEST_AUTOMATION_TOKEN_BUDGET` (default 1,200,000). Past 70% prompts are compacted before sending; past 100% the build stops with `AUTOMATION_TOKEN_BUDGET_EXHAUSTED` and its saved sections intact |
| Compaction | Long evidence strings are shortened and repeated lists trimmed (recent observations, completed sections, authored flow, ranked candidates). The current section, host feedback, tool contracts and private tokens are never touched, the packet says it was shortened, and prompts that carry code (source, mapping) are never compacted |
| Recovery | A timeout, a context-size error or a truncated answer earns exactly one retry with a compacted prompt and a shorter wait, only if at least 15 seconds of the build remain. Authentication, quota and model errors are final. Transport errors keep the retry policy below this layer. Each recovery appears as `automation.agent.model.recovery` |

**Workflow totals.** `GET /agentic-workflow-runs/:id/model-usage` aggregates calls, input, output, cached tokens and model time
per node and for the whole run from the model call records every node already writes (14 days). It carries no prompt or
response content and needs only workflow view access. The run view shows it as one summary line with a per-step table.

### Input, permissions and data

The domain builder resolves project/application membership and feature
permissions, selected environment/configuration/dataset, linked manual cases,
related Story evidence and scoped parameters. Repository hints require Automation
view access and the selected Automation context scope. Access is checked again
before model/tool dispatch and saves; model arguments cannot change the actor or
project or grant a new capability.

The model receives the complete current action and expected result, the ordered
case actions, and the linked manual steps owned by the current section. Context
includes case intent/preconditions, selected resource metadata, authorized Story
acceptance criteria, repository hints and bounded retrieved evidence. Raw dataset
rows, resource-variable collections and unrelated manual steps are omitted from
this additional context. The parameter resolver supplies the actual selected row
through its separate scoped binding channel. Repository hints remain evidence;
the native browser must establish the actual target.

Private input values remain in the authorized host/runtime. Model inputs use
exact scoped references and availability metadata. Dispatch resolves an admitted
binding only for the current section. Generated source uses native
`params["r.key"]` expressions with the versioned binding marker; data is not
rescanned as executable code. Raw generator templates remain available for fresh
Runs while one materialized value stays fixed throughout the current attempt.

The shared agent carries bounded summaries of earlier sections and the latest
observed progress through the current step. Source generation receives up to
two recent completed sections for continuity. Full evidence and saved source
remain available in protected artifacts.

An observed prerequisite, such as expanding an existing form, can bridge a
gap in the manual steps. The agent can select an enabled option when the case
leaves the choice open. A named option requires its authored or configured
value. When the missing UI transition is a tab or disclosure, a scoped review
can admit the observed target for that section and retain its native action
receipt. The next action uses evidence from the page after that transition.
Native checkbox and radio actions set an explicit state and refresh the page
evidence. The model treats consent and permission changes as blockers unless
the case explicitly calls for them. Fixed inputs and expected results remain
part of the source contract during recovery. Offline Web drafts pass the same
authored action, input, and outcome checks on their generated source. [Playwright Test Agents](https://playwright.dev/docs/test-agents) · [Playwright best practices](https://playwright.dev/docs/best-practices)

Mixed Web and API builds draft requests, assertions and response captures from
the API contract. Generation preserves configured request fields, including
endpoint, body, authentication, repeated query values, redirect policy and
timeout. Later steps receive the exact references to earlier capture
outputs. If a browser step needs a response value that exists only during
execution, the build continues as an unverified draft at that point. The
configured Test Run executes the complete sequence and resolves those values.
Native API generation authors one request per ordered section and retains
documented checks and response bindings. A brief with clearly paired requests
and expected results can expand into multiple sections. A saved section with
ambiguous requests and outcomes needs an explicit mapping. A configured Test
Run establishes the response checks against the selected environment. [OpenAPI Link Object](https://spec.openapis.org/oas/latest.html#link-object)

### Native browser tools and source authority

`automationUpstreamMcpClient` negotiates the existing authenticated TestEngine or
paired-browser transport and discovers the upstream tool catalog. The TestEngine
`automationPlaywrightMcp` adapter instantiates the pinned upstream package. Tool
names, JSON Schemas, argument shapes and results retain their native contracts;
HelloTest filters capability availability according to its interaction policy.

The configured LLM selects those discovered tools. Upstream performs browser
operations and emits their Playwright code. Source finalization preserves those
actual mutation calls exactly once and in order, binds data, and checks runnable
assertions and the allowed program boundary. It does not infer substitute
locators or regenerate already completed browser actions to repair JavaScript.
A lost transport or uncertain mutation outcome remains explicit; it cannot
trigger an automatic replay of the whole section.

Native batches stop at actions that can change the page or its controls,
including clicks, navigation, selection and submitting text. The model receives
the returned observation before choosing another target. A batch of textboxes
requires distinct current refs for enabled controls. The host validates a
multi-text form request up front and dispatches its fields individually. A text write can continue
with the rest of its batch when the complete control inventory stays stable.
New, removed, replaced or newly disabled controls trigger a fresh decision with
the confirmed writes and the control changes. Independent reads and stable
fills can share a model decision. The agent can list owned tabs and switch to an
observed popup through its saved tab binding. Tab creation, tab closing and
native dialog responses need additional saved-source contracts.

The actor ranks targets from the current accessibility snapshot using the
authored step, role, accessible name, component context and confirmed actions.
The model receives exact refs from the current target observation. Older
observations retain scoped facts and compact receipts. Grouped form decisions
carry the confirmed values and the remaining scope or retained-state checks.
The live build stays unverified when a field value is confirmed but its
authored container or retained selection remains unproved.
An explicitly open dropdown choice uses enabled, uniquely named options from
the current control. Fixed bindings keep their authored values.

Native tool receipts establish which actions completed. A known stale action
or check ref can trigger one fresh snapshot in the same session. A failed
outcome check can trigger read-only recovery. Unresolved outcomes retain the
original expectation in an unverified draft.

The actor and source stages receive recognized authored outcomes as explicit
criteria, including exact URLs, retained values and named control states.
Source validation checks that those criteria are asserted after the final
action. Other expected results remain in the authored text for generation and
review. A linked manual step with conflicting coverage or order stops the
build before provider and browser work. During interactive authoring, missing
named inputs stay missing until they are configured. Reviewed empty values can
still be used for negative tests. API outputs become available when the full
test runs in order.

Malformed source JSON receives bounded corrections using the retained native
evidence. When a source proposal rewrites confirmed form actions, the host
retains those actions and requests only the remaining executable assertions.
The same source validator checks the combined program and rejects any extra
mutation. The configured model timeout and case deadline bound each
proposal. A buffered request that times out before provider acceptance can
retry within the same deadline. A terminal model timeout retains validated
sections for review. Static host instructions precede the changing intent,
browser evidence and recovery feedback so a compatible provider can cache the
shared prefix.

Case Build page images are optional UI evidence captured from that same native
session after a tool response. Inputs, editable regions and configured private
text are masked, and a masking/capture failure yields no image. Query/fragment
data is omitted from preview URLs. The image travels as separate transport
metadata to the Build workspace; it is not a model input or an invented native
MCP tool result. Workflow generation does not request these images.

AI Build validation checks each expected result for executable assertions. It
rejects known unsupported runner features, constant checks, swallowed assertion
failures and ambiguous record checks with source-only feedback. An automatic
rebuild preserves the saved assertion contract. The isolated verifier requires
an executable check in each section with an authored expected result. Native
Playwright behavior is the reference for locator compatibility; equivalent iframe
selector spellings do not always produce equivalent composite locators. The
current engine and upstream runtime have real-browser regression coverage.

### Source to readable instructions

`automationUpstreamSectionSource` owns source finalization and calls the shared
`mapGeneratedSectionInstructions` stage. Straight-line programs with supported
operations map directly from the parsed source. More complex programs use the
configured model through `automationInstructionMapping` after source validation.

A display instruction must cover an exact parsed source operation in order and
retain its operation identity and source hash. The mapping cannot replace code,
change a selector, modify an assertion or introduce executable instructions.
Invalid display JSON receives bounded correction; an explicit parser fallback
keeps valid source available if display mapping remains invalid. Instructions,
Source and portable exports all reference the same authoritative source.

Source-only recovery can reuse protected native evidence when its case,
section/manual specification, old public samples and access still match. It
returns an unverified, unsaved proposal and opens the ordinary Source editor.
A later real Run verifies the saved result. Historical Build failures are not
rewritten into successes by a source edit.

### Persistence and execution

Saves recheck case/manual/data versions under the existing domain transaction.
A late provider failure retains previously saved sections. The case is complete
only when every required section is structurally executable; generated or
inspected source remains unverified until execution passes.

Activity shows when a completed build saved a draft for review and identifies
the section and inputs that interrupted live validation. A failure after a
confirmed save or possible browser action preserves the saved and pending
sections and directs recovery to the retained evidence. An unknown browser
outcome calls for inspecting the application state first. Full-build retry is
available for failures that can restart safely.

An interactive workflow Web case uses the existing durable operation journal
before entering the shared preview host. Its stable identity includes the real
workflow node plus the loop, Story and case position. The privacy-projected
whole-case response is stored before the outer workflow checkpoint. A retry can
therefore reuse a completed script after a lost checkpoint without repeating
submissions. An uncertain browser/model/persistence outcome blocks replay. A
nested model's `effect_dispatched:false` does not release the whole-case
reservation after possible earlier browser actions. Only Automation Engineer
artifact receipts can request the bounded 2 MiB allowance; ordinary operation
receipts retain 128 KiB. Read-only/offline previews do not reserve interactive
browser effects.

Local/remote individual-case and suite Run admission requires executable saved
instructions in every active section, rather than an inline assertion per
section. Navigation and input sections can run before an assertion in a later
section, and user-linked action-only plans can execute. Missing instructions,
invalid syntax and unsupported runtimes still block dispatch. The Run executes
only the saved actions and checks: prose expectations do not create assertions.
AI Build keeps its separate stricter assertion-quality validation.

Local/remote individual-case and suite Runs execute frozen copies of that source
with frozen scoped data. The shared Playwright artifact emitter supplies the
portable wrapper. API steps execute their structured request contract and mobile
steps retain their mobile runtime. The local paired agent must advertise support
for the saved program format before receiving it.

Worker acknowledgements follow durable commit. Optional hierarchy telemetry is
coalesced outside the queue transaction and does not hold the lease row lock or
block heartbeat renewal. Expired/uncertain attempts retain their evidence and
require an explicit retry; telemetry availability cannot authorize a replay.

### Retired and shared code

The unreachable legacy web actor branch below the upstream Build return and its
duplicate inspected-preview connection have been removed. Build-only actor
context/obligation/binding and used-object staging modules with no production
callers have been retired, along with their dedicated tests. Mixed tests retain
coverage of the living shared components using direct fixtures.

Recorder, saved-source compatibility, locator repair, verification and the
explicit Repair agent still have production callers. Their shared compiler and
runtime helpers remain separate from the Automation Engineer generator. They
are not alternate browser-generation implementations for Case Build or the
workflow node.

### Source map

| Responsibility | Implementation |
| --- | --- |
| Case and workflow entry points | [aiAutomationBuilder.service](../../services/automation/backend/services/aiAutomationBuilder.service.js), [artifactTasks](../../services/agentic/backend/workflows/artifactTasks.js) |
| HelloTest MCP domain wrapper | [domainTools](../../services/mcp/backend/domainTools.js) |
| Browser/model host | [automationUpstreamEngineer](../../services/automation/backend/lib/upstream/automationUpstreamEngineer.js) |
| Authored intent and API data flow | [browser actions](../../services/automation/backend/lib/upstream/automationUpstreamAuthoredActions.js), [API intent](../../services/automation/backend/lib/build/automationApiIntent.js), [API parameter contract](../../services/automation/backend/lib/build/automationApiParameterContract.js) |
| Native MCP transport/runtime | [automationUpstreamMcpClient](../../services/automation/backend/lib/upstream/automationUpstreamMcpClient.js), [automationPlaywrightMcp](../../testengine/backend/src/lib/automationPlaywrightMcp.ts) |
| Input and private bindings | [automationBuildContext](../../services/automation/backend/lib/build/automationBuildContext.js), [automationBrowserParameters](../../services/automation/backend/lib/parameters/automationBrowserParameters.js), [private binding scope](../../services/automation/backend/lib/upstream/automationUpstreamPrivateBindings.js) |
| Source and LLM display mapping | [section source](../../services/automation/backend/lib/upstream/automationUpstreamSectionSource.js), [instruction mapping](../../services/automation/backend/lib/build/automationInstructionMapping.js) |
| Activity delivery | [Build Agent stream](../../services/automation/backend/lib/build/automationActivityStream.js), [workflow progress](../../services/agentic/backend/workflows/automationBuildProgress.js) |
| Web recording and Codegen import | [recorder](../../testengine/backend/src/lib/recorder.ts), [Codegen locator conversion](../../testengine/backend/src/lib/recorderCodegenLocator.ts), [Codegen import parser](../../services/automation/backend/lib/recording/automationCodegenImport.js), [Plan append service](../../services/automation/backend/services/automationCodegenImport.service.js) |
| Readiness and portable output | [automationReadiness](../../services/automation/backend/services/automationReadiness.service.js), [playwrightArtifact](../../services/automation/shared/playwrightArtifact.mjs) |
| Actual execution | [webEngine](../../testengine/backend/src/lib/webEngine.ts), [queue dispatch](../../services/automation/backend/services/testEngineDispatch.service.js) |

## Reuse, execution and results

Local groups organize one plan. Shared-group instances retain their source identity and scoped parameters; generating code for an instance does not publish a shared-library edit. Cases can belong to suites while retaining their own data and run history.

Run creation freezes hook sources and their parameters. Before/after hooks run around each case. Teardown runs after setup or case failure, and hook failure policies control continuation. Reruns retain the frozen hooks. Failed-only reruns consider the latest attempt for each data row. Secrets in frozen hook data are redacted from public reads and restored only in the internal execution path.

The Playwright provider uses native Playwright page/locator behavior and retrying assertions. Execution instruments awaited operations and reports their original source line, status, duration and attempt; loops can emit multiple events on the same line. It does not invent pass results for comments, declarations or unexecuted branches. Trace/video retention follows policy for engine-owned Playwright contexts; attached CDP contexts do not get equivalent recording. Actual artifact references are attached after collection. Inline traces are capped at 8 MiB; larger traces need accessible artifact storage. [Playwright tracing](https://playwright.dev/docs/api/class-tracing) records browser operations; step outcomes and assertion results are also kept in the application run contract.

Paired local and queued remote Playwright runs use the same execution policy. Default navigation waits for commit and then probes DOM readiness within its allowance. Fresh document, fetch, and XHR traffic and an application `aria-busy` marker receive bounded advisory checks. Authored `load` and `networkidle` conditions keep their requested behavior. Native locator actions apply Playwright's action-specific checks, and native URL waits inherit the navigation timeout. Standalone exports preserve these defaults. [Playwright actionability](https://playwright.dev/docs/actionability) and [page load states](https://playwright.dev/docs/api/class-page#page-wait-for-load-state)

Saved Instructions describe business actions and assertions. Generated waits and locator resolution stay in the executable source. In execution, **Show technical checks** is off by default. Enabling it reveals automatic readiness from the engine, including observed DOM and application traffic, verified locator resolution, and action-specific checks with timings and source lines when available. An authored wait remains part of the instructions. A failed readiness check still fails its business step and reports the error in the default execution view.

Recordings keep actions in chronological order. Typing can coalesce only within an uninterrupted edit; a later click or navigation is a boundary. The UI displays all retained actions in playback order, with a count when a backend retention limit is reached.

Local, paired, and remote Web recording share the Test Engine capture path and the saved-plan compiler. The recorder and Object Repository inspector collect stable IDs, test attributes, exact roles and labels, form attributes, and component-scoped locators. Chromium DevTools' path-building rules inform CSS and XPath fallbacks. Structural paths rank below semantic and application-owned identifiers. [Chromium DevTools DOMPath](https://github.com/ChromeDevTools/devtools-frontend/blob/main/front_end/panels/elements/DOMPath.ts) · [Playwright locators](https://playwright.dev/docs/locators)

The engine uses Playwright's public `Locator.normalize()` for Codegen locator candidates. It starts with a locator that uniquely resolves to the captured element, converts the normalized locator to a supported recorded expression, and checks that expression against the same element and document scope. Application-owned identifiers keep priority over weaker text candidates. When normalization cannot be confirmed within its evidence budget, existing capture validation and fallbacks apply. Playback rechecks the recorded alternatives within the original page and frame. If viable locators disagree about the control, execution fails before dispatch. XPath stays within its document. Open shadow roots use CSS or semantic locators. [Playwright locator normalization](https://playwright.dev/docs/api/class-locator#locator-normalize) · [Pinned Playwright resolver](https://github.com/microsoft/playwright/blob/018adb570c757898e7035f23e29ebb689d1d6ead/packages/playwright-core/src/server/frames.ts)

The recording viewer binds its live stream and input to the selected browser page. It retains the last decoded frame during stream interruptions and keeps only the newest pending frame when the connection or decoder falls behind. Coordinate input waits for a fresh frame after a reconnect or page switch. A tab and a popup window use the same Playwright page contract. Recorded switches retain the reviewed page identity and opener, and replay waits for app-driven popup closure. Explicit viewer closes remain recorded actions. [Playwright pages and popups](https://playwright.dev/docs/pages)

New recordings save scroll positions when a matching wheel, touch, or scrollbar gesture explains the movement. Keyboard scrolling replays through the recorded key. Application-controlled scrolling, focus changes, and route restoration happen as effects of the original action. Playwright handles the scroll needed to reach an action target. A saved Scroll instruction explicitly moves the viewport or container during execution. [Playwright scrolling](https://playwright.dev/docs/input#scrolling)

In a fresh Playwright session, an executable first section that opens the configured Start URL performs that navigation once when no upstream hook needs the page. Resumed runs with a pending action or assertion load the configured environment. The managed execution viewer retains its decoded frame through transient capture failures and keeps the stage position stable while its status changes.

Object Repository fields retain their verified iframe path and, when captured in an owned popup, its verified route. The runner checks the selected popup before using those fields. Keyword actions require conflicting recorded alternatives to converge on one control. Playwright can resolve open shadow roots within the same page or verified frame. Playback rechecks unique frame owners and rejects an opaque, cross-origin, or replaced frame. [Playwright frame strictness](https://playwright.dev/docs/api/class-framelocator#strictness) and [shadow DOM locators](https://playwright.dev/docs/locators#locate-in-shadow-dom)

Passive inspection and field validation preserve the application viewport. Element evidence crops the visible area of the current page, and offscreen fields can still validate as unique. Explicit **Highlight** can reveal a field. When staging finds conflicting selector text, it can select a verified unique alternative; ambiguous candidates remain available for manual review. [Playwright element screenshot behavior](https://playwright.dev/docs/api/class-locator#locator-screenshot)

### Create an automation case from Playwright Codegen

When creating an automation case, choose **Web** or **Unified (mixed)** and expand **Import Playwright Codegen** in the Plan panel. Select the generated source file or paste one test from the Playwright Test target. The importer parses the generated JavaScript syntax without executing it, opening a browser, contacting the application, or calling a model. It accepts up to 64,000 bytes, 150 browser actions and assertions, and 100 independently editable sections. Supported source includes common navigation, locator actions and waits, element and page assertions, literal locator chains, and frame scopes. Supported arguments can reference a scoped input such as `params["t.customer"]`. Replace recognized private literals, typed password or verification-code keystrokes, authentication callback credentials, and local upload paths with scoped parameter expressions before import. [Playwright Codegen](https://playwright.dev/docs/codegen)

When Codegen prearms a `popup` event, performs its triggering action, and awaits the resulting page, the importer preserves that order using one awaited operation. It keeps dependent operations in the same section until all opened popups close. Later independent actions receive their own sections. A relative URL check uses a preceding authored absolute navigation on the same page. If no such navigation exists, supply an absolute URL, full URL parameter, or regular expression. The preview flags a relative navigation that requires a Test Environment base URL. Unknown statements, unsupported hooks and fixtures, and snapshot assertions produce line and column diagnostics. The preview also checks each translated section against the managed Test Engine's executable instruction contract. Any diagnostic blocks the whole import. [Playwright popup events](https://playwright.dev/docs/pages#handling-popups) · [Playwright configuration](https://playwright.dev/docs/test-use-options) · [Playwright snapshots](https://playwright.dev/docs/test-snapshots)

**Preview instructions** shows the translated sections and required inputs. Compatible Object Repository locator candidates are suggestions in the preview response. **Add sections to plan** includes the reviewed Web sections in the draft and can fill an empty case name and Start URL from the recording. **Create case** saves the case and reviewed instructions together and opens the editable Plan. Repository publication and application execution use their existing separate actions.

## Current boundaries

- Agent generation uses the configured LLM; runtime retries execute saved code again. There is no runtime LLM repair or automatic locator publication. Unbuilt `web.aiStep` and native AI instructions fail explicitly.
- Web code is an executable step body. A simple Playwright `test(...)` wrapper can be unwrapped; arbitrary multi-test suites, imported fixtures and test-runner hooks belong outside that body. Use plan groups and execution hooks.
- API steps execute their structured request. Saved JavaScript references are not API runtime overrides; edit the request JSON or request form to change execution.
- Hooks support before/after each test. Coordinated once-per-suite/run hooks and independent hook data-set iteration are not implemented.
- Native video and native per-line traces are not implemented. Native screenshots require the configured failure-capture policy.
- Isolated test fixtures verify authoring and engine behavior. Live provider credentials, private targets, remote recorder deployment and physical devices require validation in the configured environment.
- Isolated verification runs one Chromium pass on the configured data. Repeatable fixture reset, multi-browser verification and automated negative checks require additional execution support.

See [automation setup and focused checks](../../services/automation/README.md) and the [TestEngine runtime guide](../../testengine/README.md).

## Reviewed section grouping

Automation's selection action opens **Group Selected Sections**. Adjacent sections are reviewed in a modal before saving. A section's More menu provides grouping, ungrouping and conversion between local and Shared Section Groups. Grouping locks the case's section order and creates a shared source and its case references in one transaction. Cross-application reuse and incomplete selection of an existing shared group are rejected. Ungrouping or making a local copy retains the shared library source and historical run snapshots.

**Shared Section Groups** appears between Automation and Object Repository. It reuses the native shared-step library at `/shared-steps?view=automation`, including grid/list views, search, filters, creation, data and usage. The instruction editor uses the existing automation editor. Wording-only AI improvement preserves platform, code and API payload; Save Group persists the reviewed draft.

The automation library presents named sections with the same instruction preview,
source sections, behavior projection and instruction composer used by automation
cases. Sections support insertion, movement, copy/cut/paste, execution options,
implementation clearing and removal. Section dialogs update the local draft;
**Save Shared Section Group** publishes it to linked cases. Source and Gherkin
use that same draft, with structured API requests taking precedence for API
sections. Manual Shared Step Groups retain their Structured/Gherkin fragment editor.

Group Params detect references in section names, expected results, instructions
and API requests. Explicit empty defaults remain empty. A linked data row overrides
group defaults; private values stay hidden while deliberate replacement is allowed.
Removing a data policy cannot expose a previously hidden fallback: clear the
affected fallback before unlinking or changing that policy. Canonical section IDs
remain stable through reorder and synchronization; frozen execution snapshots stay
independent of subsequent library edits.


## Refactoring boundaries and operational checks

The builder composes domain adapters; it does not define separate authorization,
retry or persistence rules for each browser driver. Keep the executable contracts
behind the following focused modules:

| Responsibility | Implementation | Required boundary |
| --- | --- | --- |
| Saved-build orchestration | `automationSavedBuildVerification.service.js` | Inject source/data readers, execution, diagnosis and commit; freeze expected state until a matching verified commit. |
| Program decoding and worker receipts | `automationVerificationSections.js`, `automationVerificationReceipt.js` | Exact closed source and complete matching receipts; preserve the pipeline's public facade. |
| Locator-only repair | `automationVerificationLocatorRepair.js` | Actions may change observed targets; assertions and data remain protected. |
| Transient recovery | `automationRecoveryPolicy.ts` | Prove a section read-only before replay; cap attempts, delay and remaining run time. |
| Public progress and receipts | `automationProgressDiagnostics.js`, `automationActivityReceipts.js` | Host correlation/time, typed bounded facts, immutable outcomes and no browser argument payloads. |
| Execution diagnostic privacy | `executionOutputRedaction.ts`, `automationExecutionDiagnostics.js` | Mask public output using frozen private inputs and observed captures; retain authenticated runtime values for subsequent steps. |
| Optional export/import work | `useAutomationExportPreview.ts`, `automationOptionalModule.ts` | Load on demand, share module requests, support retry, ignore stale case/application completions. |

Freshness and access are checked after awaited progress writes and transport
preparation, immediately before verification dispatch. Cancellation and lost
ownership propagate through the same boundary. An unavailable optional progress
sink is classified and logged without converting a verified browser run into a
failure. Source-check counts and durations are numeric diagnostics, not model
usage estimates.

Normal execution never replays a whole section containing a mutation, navigation,
capture, custom callback or unsupported source. Proven read-only assertion timeout
retries keep the first failed source lines, return bounded recovery metadata and
label a recovered outcome as flaky. Permanent selector errors are terminal. This
preserves the distinction between first-pass success and
[success after retry](https://playwright.dev/docs/test-retries).
The engine test command limits concurrent test files to two so real browser and
CLI fixtures do not compete with every available CPU worker during startup.

Initial case loading does not generate the portable script or fetch thousands of
full run records for a badge. Export and ZIP import are optional chunks. Runs
history uses its summary projection only when needed; an unloaded count is unknown.
Activity polling still refetches its first event page: incremental pagination needs
a merged per-activity cache with reset, completion and race contracts before it can
replace the current evidence behavior.

Public execution notes, captures, failures and structured logs are redacted at the
worker boundary and again at host ingestion, including signed older-worker
callbacks. Private-value tracking is local to the execution and retains previous
values after a binding changes. Frozen inputs and authenticated queue capture
transport retain the actual values needed by later steps.

Raw screenshots, video and trace archives follow capture/retention policy and
run-scoped `attachment.view` plus `result.view` access. These binary artifacts can
contain sensitive page data; JSON redaction does not sanitize them. Browser traces
include page and network evidence; see the
[Playwright trace viewer](https://playwright.dev/docs/trace-viewer).

## Persistent outcome evidence

Native MCP snapshots expose up to eight visible paragraph targets as
`page_content`, after controls and semantic result nodes within the existing
120-target and 64 KiB limits. Content regions take precedence over decorative
paragraphs. These targets use the same unique, observed-DOM locator validation
as interactive controls; visible text and truncation remain explicit. Private
parameter values do not become public text locators or generated literals.

The actor compares every authored outcome with current evidence. A persistent
confirmation can establish a descriptive result after its toast disappears;
an explicitly required notification, exact text or recipient remains required.
A code-sent confirmation does not prove mailbox delivery. Reading a verification
email requires an available inbox integration or explicit test prerequisite.

After a host-observed final text assertion fails and its target disappears from
a fresh bounded snapshot, the host can permit one read-only outcome reassessment
within the existing model budget. This does not establish success or absence,
authorize another submission, or bypass independent semantic review. Current
validation errors and repeated unsupported outcomes still stop the section.

The Build tools workspace gives the output most of its width. Instructions,
Source, Build Error and Browser activity keep full labels and wrap on narrow
screens. Instructions expand with their content. Build Plan collapses Agent
brief & settings for single-case, batch and create-and-build flows; cancelled
or rejected preflight/queue requests reopen the brief for correction.

## Recorder and explicit Repair execution contracts

The following recorded-operation contracts belong to the retained Recorder and
explicit Repair components. Case Build and the workflow Engineer use the
upstream generator described above.

The Repair browser loop selects at most two locally reviewed strategy cards, bounded to
1,800 JSON characters, for the current goal and evidence. Agent Studio
Repair uses these hints; completion-only turns load none. Cards do not
install upstream skills, select credentials, change tool schemas or authorize
actions. Prompt diagnostics record selected IDs and character counts; provider
usage remains the source for actual token accounting. The source comparison and
license review are in [the agent research](../research/automation-engineer-agent.md).

The Repair browser server retains session-local handles for observed subjects. Before
an interaction, the runner rechecks the same node, page, control identity and
enclosing row/list-item context. A changed subject returns a typed, retry-safe
`not_attempted` result; the host can refresh evidence within its existing budget,
without replaying the operation. Read-only assertions remain the independent
outcome proof. A stable page ID distinguishes otherwise identical page snapshots.

Identity reads exclude entered values and selection state. They are bounded:
2,048 characters for control text or an identity attribute, 4,096 for row text,
256 select choices and 16,384 total choice characters. Incomplete identity cannot
grant an interaction. Native labels and ARIA name references are also rechecked,
with at most 16 of each and an 8,192-character combined label allowance.
Reads use the remaining inspection timeout and handle
cleanup is bounded. The check immediately precedes dispatch and pins its native
node; it does not lock application JavaScript against a later same-node change.

Where a semantic row has an observed unique application key, grounded CSS retains
that record scope in generated code instead of preferring a globally unique
button ID. Every candidate must still resolve to the captured node. Private or
unvalidated scoped candidates are excluded. Applications without a suitable key,
or with keys reused for virtual slots, still need authored record checks or a
reviewed application locator contract for reliable playback intent.

Within one model response, an unchanged complete control inventory can retain
queued targets across a host snapshot refresh. This requires the same page ID,
URL, stable target ID, role, name and complete record context. Rebound work uses
the fresh validated preferred locator and unchanged arguments. Changed dropdown
choices, ambiguous IDs, clipped evidence, copied snapshots and prior-turn refs
cannot use this path. Native select actions and explicit parameter value checks
retain their original case/suite/run references.

Agent Studio repair produces a typed proposal focused on the first failed
case-owned section. It pins the exact failed result, frozen inputs, source and
execution policies. New Playwright Runs can record the failed operation's
classification, source line, duration and a bounded observation of unique
same-origin test IDs. Repair uses that recorded screen. Confirmed timing,
environment and assertion-result issues return triage with a next action
through the built-in agent without a model call.
Proposal freshness is checked again before saving and planning. Reviewed
validation reproduces the original failure, executes
the complete repaired case and selected neighbors, then confirms a known-negative
fixture still fails its protected assertion. Setup, teardown, every successor and
frozen shared-section bindings remain part of the verification contract. Ordered
runner receipts and executed assertion-line evidence are required; an
infrastructure error is not a successful negative control. Older validation
fingerprints that omitted frozen policy require a new proposal.

Case Build and workflow drafts share the bounded locator-repair pipeline. It
preserves actions, data and assertion checkpoints, and requires a passing
isolated rerun before updating the source. Standalone repair verifies proposals
through the pinned Run protocol above.
