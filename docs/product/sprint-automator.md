# Sprint Automator

Choose **Agentic Studio → Workflows → Sprint Automator**. The template creates ten connected steps:

1. Manual Sprint trigger.
2. Read all Sprint Stories in the selected project using the workflow actor's current workspace access.
3. For each Story, enter the connected loop body with a batch of one.
4. AI Story Assurance authorizes the selected project/Sprint Story and pins its current revision.
5. AI Test Case Generator saves the generated manual cases as pending-review drafts.
6. For each Test Case, enter the nested connected loop body with one exact case.
7. AI Test Case Quality Assurance.
8. AI Test Data Generator prepares missing synthetic inputs or maps the selected Test Data Set.
9. AI Automation Engineer builds the current case using its prepared data and selected Test Environment.
10. Show saved Library cases, automation outcomes and missing inputs.

The Story loop's **loop** output connects to Story Assurance. Test Case Generator enters the inner Test Case loop, whose **loop** output connects to Test Case Quality Assurance, Test Data Generator and Automation Engineer in order. Automation Engineer returns to the inner **continue** port. The inner **done** output returns to the Story loop's **continue** port, and the outer **done** output connects to Sprint results. Each case records an outcome before the next case starts. Each Story's case loop finishes before the next Story starts. The Result node reports how many Stories and cases reached each stage. Batch input, output and saved Library receipts remain inspectable for every iteration.

Native task failures retain their node, Story and loop-batch identity. Case
assurance and automation failures also identify the exact zero-based
`case_index` and draft identity, without copying case contents or model output
into diagnostics. Exhausted JSON/schema correction is a validation failure;
it does not automatically replay the unchanged node. Provider transport and
capacity failures retain their separate retry policy. Completed model budgets,
output limits, refusals and execution deadlines are not reset by a node retry.

The original eight-step template upgrades to this connected loop when opened through the workflow service. Saved task guidance, connection, Sprint and explicit publication policies are retained. Customized graphs keep their connections. Accepted run snapshots keep their original graph.

Select the project and application in the workspace. The **Sprint Automator setup** panel preloads ten permitted Sprints and supports searching by name or ID. New templates generate one complete Test Case per Story by default. Choose the Sprint and configure the model, case limit, format and guidance in their nodes. Use **Configure Automation Build Agent** to link a project/application Test Environment with the reviewed base URL and existing account variables such as `username` and `password`. Reference them as `@r.username` and `@r.password` in steps that require sign-in. The builder performs authored browser actions by default on new workflows. **Inspect the starting page only** observes the entry page, and **Generate without a browser** uses supplied evidence. To verify generated Web tests in fresh Chromium, select a Test Environment and a verification mode. Saving preserves explicit case limits, modes, and environment selections on existing workflows.

An older or customized workflow that uses the **Sprint Stories API** connection still needs a managed HTTP connection and a personal **Read** key under **Settings → API Keys**. Configure `X-API-Key` and GET on that connection and select it on the **Read all Sprint Stories** node. The server applies the credential at request time. Use the managed connection credential field for the key.

The manual input accepts:

```json
{
  "sprint_id": "the-saved-sprint-id",
  "integration_id": "optional-selected-model-id",
  "max_cases_per_story": 1,
  "authoring_mode": "structured",
  "automation_start_url": "https://your-reviewed-web-application.example",
  "generation_instructions": ""
}
```

Use the saved Sprint identifier, not its display label. Project/application scope comes from the workflow; optional input scope must match it. A node's model selection overrides the trigger model; otherwise each native feature uses its configured model default. Web automation needs a reviewed start URL. API-only cases use their supplied API URLs and assertions and do not require a browser start URL. Structured and Gherkin case drafts retain their authored behavior.

Readiness checks the current trigger values and the actual feature model for each native task. Changing the Sprint or model invalidates the displayed readiness result. Native AI tasks invoke the native artifact services; workspace specialist nodes review project evidence and perform their configured handoffs. They have separate node library groups and execution contracts.

The workspace reader follows every returned cursor. Repeated cursors, incomplete responses and Sprints over 100 Stories fail explicitly. Connected loops share a ceiling of 100 total batches and 1,000 body step executions, including nested loops. Before the first Story starts, Sprint Automator checks the complete returned Story count against the configured case count. The standard template supports at most 50 Stories with one case each, 16 Stories with five cases each, or nine Stories with ten cases each. Readiness reports the capacity for the saved graph. Split a larger Sprint or lower the case count. An oversized scope stops before model generation or Library publication. Generated output supports 1–10 cases per Story, up to 2 MB per native step, and a bounded workflow deadline up to one hour. Standard review workflows retain their existing three-minute and 128 KB limits.

Each native step sequentially processes every incoming Story packet and passes its actual typed output to the next step. Packets preserve the Story identifier/revision, assurance report, deterministic native metrics, comparison, generated cases, per-case quality review, and generated automation requests/code. A changed Story or changed case fingerprint prevents downstream use. Upstream model analysis is context, not new product authority. Native authoring and assurance prompts remain governed through Admin AI Controls, with optional node guidance saved in the workflow.

The generator prioritizes the Story's primary journey, with ordered actions and observable checks through the final business outcome. v9 validates the selected Story, the cited outcome text, and the draft's matching steps and final assertion before publication. It allows one correction within the existing model allowance when validation fails. Additional case slots cover distinct documented outcomes. Test Data preserves supplied values and intentional blanks. It uses reviewed dataset bindings and can synthesize realistically formatted fictional values for missing case-owned inputs. Missing existing accounts, expected values, and partial or ambiguous dataset columns require review.

Sprint Automator saves each successfully generated Test Case into the Library automatically before quality assurance or automation starts. Cases are marked **AI generated**, remain **Draft**, and have **Review pending**. No acceptance click is required. Missing automation inputs or a later model failure do not remove already saved cases. The output links to the saved Library records alongside their native metrics, evidence and assessments.

The template records `settings.template_id = "sprint-automator"` and `settings.library_publication_mode = "automatic"`. Publication uses the exact recorded generated cases, selected Story revision and current actor permissions. Native Test Case creation and an idempotent receipt share a transaction, so checkpoint or request replay returns the original record. Complete automation plans are saved ready for run review and linked to their generated manual cases. They remain unverified drafts until a passing Test Engine run establishes executed behavior. Cases that still need build inputs retain their manual draft. Other workflows keep their explicit draft-acceptance behavior.

Test Case assurance separately reports **Automation readiness** with evidence references and any missing API contracts, authentication context, test data or fixtures. Assurance gets the availability of the configured Start URL and relevant environment variable names from the connected Build node. Build receives the pinned manual case, its data-source and binding context, and the selected environment. Protected values resolve at runtime. A protected parameter bound to the linked environment keeps that source when a dataset has a matching column. Under **Require ready**, only an explicit `ready` assessment advances to automation generation. The default **Build Agent verifies inputs** policy lets the native builder check the same pinned Story and case contract independently. Missing inputs and affected sections stay visible beside the saved manual case.

Case Generation receives the available parameter names from its authorized, connected Test Data and Automation Build nodes. It can reuse an existing `@t` or `@r` reference for the corresponding Story input. The selected dataset is linked to the generated manual case when it is saved, so a case-scoped build can use the same input source. Assurance checks those bindings again for the exact case and distinguishes a configured fresh-value generator, a missing fixture, and an ordinary input that Test Data can synthesize. Model requests contain availability and binding names. Stored values and templates resolve at runtime.

To retry a single saved manual case in an Automation Build node, select that case, its Test Environment, and the Test Data Set used for the Sprint. The node uses the case’s linked dataset by default. If both the case and node specify a dataset, select the same one in both places.

On supported models at the official OpenAI endpoint, assurance sends a strict generation schema for the review's required fields, finding categories and exact evidence references. String lengths, duplicate citations and the nonempty-assessment rule remain checked against the full native contract after generation. Advisory readiness may be null and then displays as unknown. Other compatible endpoints and older model snapshots retain JSON mode with the same native validation and one bounded format repair. The workflow never changes the selected model to recover from invalid output.

The workflow also checks generated inputs before an automation model call. Entire `[Missing: …]` or `[Required: …]` parameter values, exact self-references, circular reference declarations, and unavailable referenced Test Case or suite inputs are unmet inputs. These checks use native parameter names and namespace precedence, including bracketed names. They do not rewrite parameter values or add recursive substitution: finite aliases ending in concrete declared values retain their native literal meaning. JSON, embedded reference text and intentionally empty values remain test data, and future run captures may be supplied by earlier automation steps. **Automation needs input** lists parameter names and missing context beside each assessed case without disclosing configured values.

When a case lacks application context, dataset bindings, protected runtime inputs or a browser Start URL, it records the specific input gap and the loops advance. The built-in template also retains isolated case failures and recoverable provider errors for review while processing the remaining cases and Stories. Generated manual cases remain saved with review pending. Cancellation, denied access, and unknown outcomes from dispatched actions can stop the run. Configure credentials through managed connections or secure test data.

Live validation and draft generation have separate outcomes. When the LLM observes an application failure or a mismatch with a fixed expected value, it can report a specific blocker. The host then stops live browser actions and asks the LLM to author the remaining unverified sections, preserving every confirmed action as an ordered prefix and retaining the original expected values. A complete source-validated draft can be published for review with **Draft generated · Live validation blocked · unverified** and its stopping reason. Missing executable contracts remain input gaps; uncertain actions and transport failures stop work without replay. A blocked live check never becomes a passing execution or triggers an automatic verification rerun.

The planner can request native console and network summaries to diagnose loading or application failures. Vision-capable integrations can also request the current screenshot; only authenticated host-masked pixels enter the model channel. Raw native image blocks, request bodies, headers and route-mocking tools are not exposed to the planner. These observations support LLM decisions and do not replace the authored business assertions.

The run inspector shows the selected Story, its cited outcome, each generated action and expected result, and the source of the prepared bindings. Use **Review per-case results** on the final node to reach the Library links and outstanding inputs. **Browser actions observed** records the interactive authoring evidence. **Verified in isolation** requires a passing Chromium replay with an assertion receipt. A replay uses the same linked Test Data Set and materializes fresh generated values so creation journeys can use new unique inputs. Credentials and fixed data retain their existing sources.

The isolated verifier accepts a bounded Playwright program, including supported scoped locators and explicit route waits. Each generated section defines the locators it uses because Test Engine runs sections in separate JavaScript scopes. The receipt identifies one fresh Chromium replay and reports its assertion count. A failed replay identifies the section and operation when that evidence is available. Use **Test Runs** for a dataset matrix or a complete draft that uses additional supported Playwright syntax. The Sprint results show whether the saved script has a passing Build replay or still needs a Test Run. A case with a known live blocker can open its own Build setup from the saved manual case.

When the TestEngine gateway is temporarily unavailable, Automation Build retries the session handshake across a bounded recovery window before opening the application. Once browser actions begin, the startup retry policy can no longer redispatch them.

The normal API schema migration includes `workflow_draft_acceptances` and advances the main schema to version 15. It also removes the obsolete receipt uniqueness rule that blocked a second effectful node iteration, while retaining existing operation receipts and their primary keys. Older installations must run the normal migration before starting the updated API in verify mode. The selected user needs workflow run/view access, Story view/AI access, Test Case AI/create access, and automation AI/build/code access for the full chain. Automatic automation publication also requires automation view access. Account status, current permissions, feature access, project/application ownership and Story revisions are checked again when saving.

Selecting the template loads the permitted Sprint choices; it does not fetch their Stories or invoke a model provider. Missing configuration is reported by readiness or trigger validation. Existing Temporal configuration can run the same native steps; a stopped activity with an uncertain result is not automatically replayed as a fresh model invocation. Completed node results and current-item progress remain inspectable after cancellation or failure.

Terminal status writes have a bounded recovery path through a separate database connection when the normal connection pool is unavailable. Recovery writes execution metadata only and never repeats a node, model call or external action. If persistence remains unavailable, the worker retains its terminal snapshot for recovery on a later read and logs a sanitized diagnostic.

The general HTTP Request node supports GET, POST, PUT, PATCH, DELETE, HEAD and OPTIONS when enabled on its managed connection. URL and JSON body mappings preserve typed values. GET and HEAD omit request bodies. Story writes use `/requirements` for POST and `/requirements/{id}` for PUT; PUT requires the current Story revision. An uncertain write outcome is recorded with its operation identifier and cannot be automatically replayed. A completed operation receipt is reused within the same workflow run and node; a deliberately new run is a new operation.

Developers can run `node scripts/checks/test-sprint-automator-postgres.mjs` against the local stack. It verifies schema upgrade, automatic pending-review publication, other workflows' manual acceptance, concurrent replay, immutable lineage, permission revocation, receipt rollback and Story row locking. The full native pipeline uses a local HTTP model fixture with actual services, MCP retrieval, encrypted Settings credentials and API-key Story access. It proves cases are saved before assurance begins, missing-input cases remain in the Library, and validated automation retains its manual link and unverified status. It also exercises terminal recovery while all normal database connections are held. No paid model provider is called by this verification script.
