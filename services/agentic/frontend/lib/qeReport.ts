/** The SpecToScript QE report as served by GET /agentic-workflow-runs/:id/qe-report. */
export type QeVerification = { status: "passed" | "needs_input" | string; checks?: string[]; limitations?: string[] };
export type QeDimension = { id: string; name: string; weight: number; score: number; verdict: "PASS" | "FAIL"; rationale: string };
export type QeInvestStory = { story_id: string; display_id: string | null; title: string; dimensions: QeDimension[]; overall: number; verdict: "PASS" | "FAIL"; adjustments?: Array<{ dimension: string; proposed: number; applied: number; reason: string }> };
export type QeFinding = { id: string; file: string; location: string; category: string; class?: string; masked?: string; required_replacement: string; severity: "BLOCKER" | "WARNING" };
export type QeCaseResult = { case_index: number; client_id: string; title: string; scenarios: string[]; automation_state: "runnable" | "limited" | "blocked" | "not_built";
  security: null | { gate_status: "PASSED" | "PASSED_WITH_WARNINGS" | "FAILED"; publication: string; summary: { blockers: number; warnings: number }; findings: QeFinding[] } };
export type QeScenario = { id: string; description: string; type: string; sources: string[]; expected: string; http_status: number | null; confidence: string; data_feasibility: string; environment: string; setup_summary: string };
export type QeTraceRow = { scenario: string; type: string; description: string; automation_candidate: "Yes" | "No"; automation_readiness: string; cases: Array<{ title: string }>; status: "covered" | "not_generated" };
export type QeStory = {
  story_id: string; display_id: string | null; title: string; status: "passed" | "needs_input" | string; case_count: number;
  story_intake?: { acceptance_criteria: Array<{ id: string; text: string; testable: boolean }>; ambiguities: Array<{ severity: string; message: string }>; api_hints: Record<string, string | null>; invest: { overall: number; verdict: string }; verification: QeVerification; failure?: { message: string } };
  api_contract?: { endpoints: Array<{ id: string; method: string; path: string; evidence_class: string; confidence: string; status_codes: Array<{ status: number }> }>; ambiguities: Array<{ id: string; area: string; detail: string }>; coverage_gaps: string[]; verification: QeVerification; failure?: { message: string } };
  business_rules?: { rules: Array<{ id: string; statement: string; testable: boolean | string }>; obligations: Array<{ id: string; category: string; condition: string; expected: string; http_status: number | null }>;
    ambiguities: Array<{ id: string; area: string; unknown: string; required_confirmation: string }>; category_status: Array<{ category: string; label: string; status: string; obligations: number; reason?: string }>; verification: QeVerification; failure?: { message: string } };
  existing_test_reuse?: { coverage: Array<{ covers: string; test_case_id: string; coverage: string }>; feature_decision: { decision: string; reason: string }; gaps: Array<{ gap: string }>; verification: QeVerification; failure?: { message: string } };
  scenario_design?: { scenarios: QeScenario[]; obligation_coverage: Array<{ obligation: string; status: string; reference: string | null }>; verification: QeVerification; failure?: { message: string } };
  traceability?: { rows: QeTraceRow[]; unknown_references: unknown[]; summary: { scenarios: number; covered: number; not_generated: number; journeys: number; journeys_covered: number } };
  case_results?: QeCaseResult[];
};
export type QeOpenAction = { story_id: string; display_id: string | null; ambiguity: string; area: string; unknown: string; question: string; automation_impact: string; owner_role: string; blocked_obligations: string[]; blocked_scenarios: string[] };
export type QeAutomationItem = { story_id: string; display_id: string | null; title: string; client_id: string; scenarios: string[] };
export type QeReport = {
  run: { id: string; status: string; workflow_name: string | null; created_at: string | null; sprint_id: string; template_version: number | null };
  totals: { stories: number; invest_passed: number; invest_scored: number; average_invest: number | null; endpoints: number; rules: number; obligations: number; ambiguities: number; scenarios: number; journeys: number;
    scenarios_covered: number; scenarios_not_generated: number; cases: number; automation: { runnable: number; limited: number; blocked: number; not_built: number };
    security: { gate_status: "PASSED" | "PASSED_WITH_WARNINGS" | "FAILED" | null; failed: number; warned: number; passed: number; scanned: number } };
  invest: { stories: QeInvestStory[]; pass_threshold: number; html: string | null };
  stories: QeStory[];
  automation_plan: { runnable: QeAutomationItem[]; limited: QeAutomationItem[]; blocked: QeAutomationItem[]; not_built: QeAutomationItem[]; open_actions: QeOpenAction[] };
};
export type QeReportRun = { id: string; workflow_id: string; workflow_name: string | null; status: string; created_at: string | null; app_type_id: string | null; sprint_id: string | null; template_version: number | null };
