import type { QueryClient } from "@tanstack/react-query";

/** Keep invalidation prefixes stable across case, repository and activity surfaces. */
export const automationQueryKeys = {
  cases: (appTypeId: string) => ["test-cases", "automation-workspace", appTypeId] as const,
  caseDetail: (projectId: string, id: string) => ["test-case-detail", projectId || "unselected", id] as const,
  steps: (id: string) => ["test-steps", "automation-workspace", id] as const,
  repository: (projectId: string, appTypeId: string) => ["automation-learning-cache", "automation-workspace", projectId, appTypeId] as const,
  activity: (projectId: string, appTypeId: string, caseId?: string, transactionId?: string) => ["automation-agent-activity", projectId, appTypeId, caseId, transactionId] as const,
  activityHistory: (projectId: string, appTypeId: string, caseId?: string) => ["automation-agent-history", projectId, appTypeId, caseId] as const,
  activityRecord: (scope: string, id: string) => ["automation-agent-record", scope, id] as const
};

export function invalidateAutomationWorkspace(client: QueryClient) {
  for (const key of ["test-cases", "test-case-detail", "global-test-cases", "global-test-case-results", "test-case-metrics",
    "test-case-picker", "test-case-picker-selected", "design-test-cases", "design-run-scope-cases", "test-steps",
    "automation-learning-cache", "automation-repository-context", "workspace-transactions", "test-case-suites",
    "test-case-modules", "test-suites", "execution-results", "execution-history"]) {
    void client.invalidateQueries({ queryKey: [key] });
  }
}
