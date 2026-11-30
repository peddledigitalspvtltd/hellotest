import { useAutomationRunMutations } from "../../hooks/useAutomationRunMutations";
import type { AutomationCasesActionPorts } from "./automationCasesTypes";

export function useAutomationCaseRuns(ports: AutomationCasesActionPorts) {
    const { automatedCases, showError, setPendingRemoteRun, setRunReviewError, setRunReviewRequest,
        projectId, appTypeId, session, setSelectedAutomationCaseIds } = ports;
    const runMutations = useAutomationRunMutations({
        ...ports, userId: session?.user.id, clearSelection: () => setSelectedAutomationCaseIds([])
    });
    const requestAutomationRun = (mode: "local" | "remote", caseIds: string[]) => {
        const targets = [...new Set(caseIds)].filter(id => automatedCases.some(testCase => testCase.id === id));
        if (!targets.length) {
            showError(new Error("Select at least one automation case."), "Selection required.");
            return;
        }
        setPendingRemoteRun(null);
        setRunReviewError("");
        setRunReviewRequest({ mode, caseIds: targets, projectId, appTypeId, requestId: crypto.randomUUID() });
    };
    return { requestAutomationRun, ...runMutations };
}
