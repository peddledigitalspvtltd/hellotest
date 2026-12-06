# SpecToScript QE pipeline

This document records the move of the legacy **QE MCP server (`qe-mcp-v1`)** into the HelloTest platform as stages of the
**SpecToScript** workflow. It lists what the old system did, how each part maps onto HelloTest, which agents are new, which
existing ones changed, and how the result is reported.

## 1. The old implementation, file by file

`qe-mcp-v1` is a Python **context provider**, not an agent runtime. A coding assistant (Tabnine) did all reasoning, repository
reading and file writing; the server only served guidance and a structural check.

| Part | What it did |
| --- | --- |
| `src/server.py` | MCP server (stdio or SSE) with three tools: `get_qe_framework_guidelines(stage)`, `validate_qe_checkpoint(stage, content)`, `get_qe_stage_summary(stage)`. |
| `src/qe_context_provider.py` | Loads stages 1–9 from `guidelinesv1/*.md` into memory. `validate_checkpoint` only checks that content exists, has a `#` heading, a `##` section and is over 100 characters. |
| `src/utils/*` | A second, unused copy of the validator and a `##` section splitter. |
| `guidelinesv1/01–09` | The nine active stage packs (below). `10` (execution reporting) and `11` (change impact) were defined but never active. |
| `guidelines-changelogs/*` | Per-stage YAML (version, inputs, profile support) and a registry. The YAML versions drift from the Markdown headers (stage 3 is v4 in YAML, v2 in Markdown). |
| `reference docs/*` | Frozen v1 and v2.1 architecture notes and the architecture diagram. |
| `inputs/` (referenced, **not shipped**) | `test-repo-conventions.md`, `test-data-conventions.md`, `test-contract-conventions.md`, `jira-story.md`, `docs/ARCHITECTURE.md`. Stages 2–9 depend on them. |

### The nine stages

| # | Stage | Reads | Produces | Rules worth keeping |
| --- | --- | --- | --- | --- |
| 1 | Jira Intake | the story | `01-jira-story.md` and the **INVEST HTML dashboard** | Never invent technical detail; normalise ACs into action + outcome; six INVEST dimensions scored 0–100 with a fixed rubric; overall = I×.15 + N×.15 + V×.20 + E×.20 + S×.15 + T×.15; pass ≥ 75. |
| 2 | Repository Discovery | stage 1, docs | repository landscape, call-chain topology | Docs first, then source scan; controller → service → repository chain; REUSE vs NEW for existing tests. |
| 3 | Code Comprehension | topology, contract and data conventions | impacted files, **API contract** | Spec-confirmed values override source (`CONFIRMED_FROM_SPEC`); source-only enums are flagged as assumptions; evidence classes and applicability. |
| 4 | Business Rule Discovery | contract, source | rules (`BR-JIRA/ARCH/ENTITY/CODE-*`), obligations (`OBL-FIELD/ENUM/REL/IDEMP/DUP/COLL/DEL/ISO/ERR-*`), ambiguities (`AMB-*`) | Unconfirmed behaviour becomes an ambiguity, never an obligation; every obligation category present or "Not applicable — reason". |
| 5 | Existing Test Reuse | rules, repository | reuse decisions | EXTEND vs NEW; payload suitability; nothing is reused only because it exists. |
| 6 | Scenario Design | all of the above | scenarios | A **Journey** scenario is mandatory; every obligation has a disposition (scenario, existing coverage or specific skip); data feasibility is separate from scenario value; **self-seedability** is checked before "missing seed data". |
| 7 | Test Case Design | scenarios | foundation cases | One case per scenario; negative cases change one condition; automation candidate and automation readiness are separate. |
| 8 | Automation Generation | cases | Karate files, automation plan | Self-seed instead of static ids; chain journey steps in one scenario; no two identical payloads; every blocked scenario has a structured open action. |
| 9 | Security Governance | generated files | PII and secret scan | **Blocking gate**: `FAILED` blocks everything after it, `PASSED_WITH_WARNINGS` needs human sign-off. |
| 10 / 11 | Execution reporting / change impact | – | – | Defined, never active. |

The only visual report in the old system is the **INVEST dashboard** (badges, overall banner, story × dimension heatmap,
dimension cards), saved as a single self-contained HTML file.

## 2. What HelloTest already had

| Old stage | HelloTest today | Gap |
| --- | --- | --- |
| 1 Intake / INVEST | `story-assurance` scores four *different* dimensions (industry standards, usefulness, design maturity, market patterns). | No INVEST, no normalised ACs, no dashboard. |
| 2 Repository discovery | `repositoryAgent` nodes (`object_repository`, `api_tests`, `repository_knowledge`, `component_tests`) feed `workflow_sources`. | Evidence exists; no call-chain topology. Kept as the repository evidence source. |
| 3 Code comprehension | `storyApiContractEvidence` parses OpenAPI, Postman, HAR and cURL into a reviewed contract (last month's work). | No consolidated contract with evidence classes and ambiguities. |
| 4 Business rules | none | **Missing.** |
| 5 Test reuse | none (generation does not look at existing Library cases) | **Missing.** |
| 6 Scenario design | none (generation goes straight from story to cases) | **Missing.** |
| 7 Test case design | `test-case-generation`, `test-case-assurance`, `test-data-generator` | Cases carry no scenario or obligation traceability, no automation candidate/readiness. |
| 8 Automation generation | `automation-engineer` (Automation Build Agent) | Does not report runnable / limited / blocked against scenarios. |
| 9 Security governance | `sanitizeAiText` and credential policies on model input | No gate that scans *generated* cases, data and automation for PII and secrets. |
| Report | Run detail pages | No QE dashboard; Executions has no place for it. |

## 3. Plan and result

New native agents (workflow `artifactTask` nodes, inside the per-Story loop):

| Task | Replaces | Model | Host-enforced contract |
| --- | --- | --- | --- |
| `story-intake` | Stage 1 | yes | rubric bands, weighted overall and pass/fail are computed by the host, not the model; HTML dashboard rendered from the legacy template |
| `contract-comprehension` | Stage 3 | no | contract assembled from reviewed API sources and repository routes; evidence classes; ambiguity for every unconfirmed enum |
| `business-rule-discovery` | Stage 4 | yes | ID grammar, obligation category completeness, no obligation from an ambiguity |
| `existing-test-reuse` | Stage 5 | yes | every cited Library case must exist in the project |
| `scenario-design` | Stage 6 | yes | at least one Journey, every obligation dispositioned, self-seedability before "missing seed data", no hard result for ambiguous behaviour |
| `security-governance` | Stage 9 | no | deterministic PII and secret scan of cases, test data and automation; `PASSED`, `PASSED_WITH_WARNINGS` or `FAILED`; publication is withheld on `FAILED` |

Existing nodes improved: `test-case-generation` consumes the scenario plan and returns scenario traceability;
`automation-engineer` results are folded into a runnable / limited / blocked automation plan; the workflow output node carries
the QE report. Stages 2 and 8 reuse the repository agents and the Automation Build Agent instead of being rewritten.

Reporting: `GET /agentic-workflow-runs/:id/qe-report` projects a run into a report; **Executions → QE reports** lists SpecToScript
runs and opens the legacy INVEST dashboard unchanged, followed by the stage results.

Stages 10 and 11 stay out of scope, as they were in the old system: HelloTest already has runs, run reports and change-impact
analysis.
