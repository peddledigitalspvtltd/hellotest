import type { api } from "@hellotest/platform/frontend/src/lib/api";
import type { AutomationRunPlanReceipt, AutomationRunProfile, AutomationRunReviewRequest } from "../components/AutomationRunReviewDialog";
import { requireReadyAutomation, type AutomationReadiness } from "./automationReadiness";
import { confirmReviewedAutomationRun } from "./automationRunDispatch";

export type AutomationRunMode = "local" | "remote";
type RunInput = Parameters<typeof api.executions.createLocalRun>[0];
type ExecutionClient = Pick<typeof api.executions, "createLocalRun" | "create">;

/** Execution creation owns dispatch; starting a remote run again is a duplicate. */
export async function handoverAutomationRun(client: ExecutionClient, mode: AutomationRunMode, input: RunInput, requestId?: string) {
  const test_case_ids = [...new Set(input.test_case_ids)];
  if (!test_case_ids.length) throw new Error("Select at least one automation case before running.");
  const payload = { ...input, test_case_ids };
  if (mode === "local") return client.createLocalRun(payload);
  const remote = { ...payload, execution_mode: "remote" as const };
  return requestId ? client.create(remote, { idempotencyKey: requestId }) : client.create(remote);
}

export async function dispatchReviewedAutomationRun(client: ExecutionClient & Pick<typeof api.executions, "get">, {
  request, profile, receipt, reviewed, userId, inspectSavedPlans
}: {
  request: AutomationRunReviewRequest; profile: AutomationRunProfile; receipt: AutomationRunPlanReceipt;
  reviewed: AutomationReadiness[]; userId: string; inspectSavedPlans: (caseIds: string[]) => Promise<AutomationReadiness[]>;
}) {
  const current = await inspectSavedPlans(request.caseIds);
  requireReadyAutomation(current);
  if (current.length !== request.caseIds.length || current.some(item => {
    const previous = reviewed.find(result => result.id === item.id);
    return !previous || previous.revision !== item.revision || previous.updatedAt !== item.updatedAt || previous.planSignature !== item.planSignature;
  })) throw new Error("A saved plan changed during review. Recheck before starting.");

  const response = await handoverAutomationRun(client, request.mode, {
    project_id: request.projectId, app_type_id: request.appTypeId, test_case_ids: request.caseIds,
    name: reviewed.length === 1 ? `${reviewed[0].title} ${request.mode === "local" ? "Local" : "Remote"} Run` : `Automation ${request.mode} run · ${reviewed.length} cases`,
    created_by: userId,
    test_environment_id: profile.environmentId || undefined,
    test_configuration_id: profile.configurationId || undefined,
    test_data_set_id: profile.dataSetId || undefined,
    suite_context_id: profile.suiteContextId || undefined,
    expected_case_revisions: receipt
  }, request.requestId);
  return confirmReviewedAutomationRun(response, request, id => client.get(id));
}
