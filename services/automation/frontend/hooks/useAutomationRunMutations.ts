import { dispatchReviewedAutomationRun } from "../lib/automationExecution";
import type { AutomationRunReviewRequest, AutomationRunProfile, AutomationRunPlanReceipt } from "../components/AutomationRunReviewDialog";
import type { AutomationReadiness } from "../lib/automationReadiness";
import { AutomationStartError, retrySavedAutomationRun, type PendingAutomationRun } from "../lib/automationRunDispatch";
import { useMutation, type QueryClient } from "@tanstack/react-query";
import type { NavigateFunction } from "react-router-dom";
import { api } from "@hellotest/platform/frontend/src/lib/api";

export function useAutomationRunMutations({ canRunLocalAutomation, canRunRemoteAutomation, userId, projectId, appTypeId, inspectSavedPlans,
    setRunReviewRequest, setPendingRemoteRun, setRunReviewError, queryClient, clearSelection, navigate, showSuccess, pendingRemoteRun }: {
    canRunLocalAutomation: boolean;
    canRunRemoteAutomation: boolean;
    userId?: string;
    projectId: string;
    appTypeId: string;
    inspectSavedPlans: (caseIds: string[]) => Promise<AutomationReadiness[]>;
    pendingRemoteRun: PendingAutomationRun | null;
    setRunReviewRequest: (request: null) => void;
    setPendingRemoteRun: (run: PendingAutomationRun | null) => void;
    setRunReviewError: (message: string) => void;
    queryClient: QueryClient;
    clearSelection: () => void;
    navigate: NavigateFunction;
    showSuccess: (message: string) => void;
}) {
    const runSelectedAutomationCases = useMutation({
        mutationFn: async ({ request, reviewed, profile, receipt }: {
            request: AutomationRunReviewRequest;
            reviewed: AutomationReadiness[];
            profile: AutomationRunProfile;
            receipt: AutomationRunPlanReceipt;
        }) => {
            if (request.mode === "local" && !canRunLocalAutomation)
                throw new Error("Permission required: automation.run.local");
            if (request.mode === "remote" && !canRunRemoteAutomation)
                throw new Error("Permission required: automation.run.remote");
            if (!userId || request.projectId !== projectId || request.appTypeId !== appTypeId)
                throw new Error("The workspace changed. Review your selection again.");
            return dispatchReviewedAutomationRun(api.executions, { request, profile, receipt, reviewed, userId, inspectSavedPlans });
        },
        onSuccess: async ({ id, mode, count }) => {
            setRunReviewRequest(null);
            setPendingRemoteRun(null);
            setRunReviewError("");
            await Promise.all([queryClient.invalidateQueries({ queryKey: ["executions"] }), queryClient.invalidateQueries({ queryKey: ["workspace-transactions"] })]);
            clearSelection();
            navigate(`/executions?view=${mode === "local" ? "local-runs" : "suite-runs"}&execution=${id}`);
            showSuccess(`${mode === "local" ? "Local" : "Remote"} automation started with ${count} case${count === 1 ? "" : "s"}.`);
        },
        onError: error => {
            if (error instanceof AutomationStartError)
                setPendingRemoteRun(error.receipt);
            setRunReviewError(error instanceof Error ? error.message : "Unable to start this run.");
        }
    });
    const retryRemoteAutomationStart = useMutation({
        mutationFn: async () => {
            if (!pendingRemoteRun || !canRunRemoteAutomation || pendingRemoteRun.projectId !== projectId || pendingRemoteRun.appTypeId !== appTypeId)
                throw new Error("Return to the original workspace to retry this run.");
            return retrySavedAutomationRun(pendingRemoteRun, id => api.executions.get(id), id => api.executions.start(id, { execution_mode: "remote" }));
        },
        onSuccess: receipt => {
            setRunReviewRequest(null);
            setPendingRemoteRun(null);
            setRunReviewError("");
            void queryClient.invalidateQueries({ queryKey: ["executions"] });
            navigate(`/executions?view=suite-runs&execution=${receipt.id}`);
            showSuccess(receipt.alreadyStarted ? "Opened the saved run’s evidence." : "The saved automation run has started.");
        },
        onError: error => {
            if (error instanceof AutomationStartError)
                setPendingRemoteRun(error.receipt);
            setRunReviewError(error instanceof Error ? error.message : "The engine could not start this run.");
        }
    });
    return { runSelectedAutomationCases, retryRemoteAutomationStart };
}
