import profiles from "../../shared/workflowNativeTasks.json";
import type { AgenticWorkflowNodeData } from "@hellotest/platform/frontend/src/types";

export const nativeTaskProfiles = profiles;
export const sprintCaseGenerationGuidance = profiles["test-case-generation"].sprintJourneyCoverage;
export const DEFAULT_SPRINT_CASES_PER_STORY = 1;
export const SPRINT_JOURNEY_TEMPLATE_VERSION = 9;
export const automationAgentPresets = [
  { runtime: 'web', label: 'Web Automation Agent', description: 'Build Playwright automation from a manual web Test Case.' },
  { runtime: 'api', label: 'API Automation Agent', description: 'Build native HTTP requests and assertions from a manual API Test Case.' },
] as const;
export function nativeTaskDefaults(id: string): AgenticWorkflowNodeData {
  const profile = profiles[id as keyof typeof profiles];
  return profile ? { artifactTask: id, label: profile.label, summary: profile.description,
    task: profile.task, instructions: profile.instructions, guardrails: profile.guardrails,
    ...("readinessPolicy" in profile ? { readinessPolicy: profile.readinessPolicy } : {}),
    ...(id === "automation-engineer" ? { automationRuntime: 'auto', inspectBrowser: true, automationBrowserMode: "read_only", automationSource: "manual_case" } : {}) } : {};
}

export function automationAgentDefaults(preset: typeof automationAgentPresets[number]): AgenticWorkflowNodeData {
  return { ...nativeTaskDefaults('automation-engineer'), label: preset.label, summary: preset.description, automationRuntime: preset.runtime };
}

/** An explicit reset replaces guidance without changing execution settings. */
export function nativeTaskResetPatch(id: string): Partial<AgenticWorkflowNodeData> {
  const defaults = nativeTaskDefaults(id);
  return { task: defaults.task, instructions: defaults.instructions, guardrails: defaults.guardrails, prompt: "",
    ...(id === "test-case-generation" ? { generationInstructions: "" } : {}) };
}

/** Backfill old definitions without replacing any saved or intentionally empty guidance. */
export function withNativeTaskDefaults(data: AgenticWorkflowNodeData): AgenticWorkflowNodeData {
  if (data.kind !== "artifactTask") return data;
  const defaults = nativeTaskDefaults(String(data.artifactTask || ""));
  return { ...defaults, ...data,
    ...(data.artifactTask === "automation-engineer" && data.automationSource == null ? {automationSource:'sprint'} : {}),
    ...(data.artifactTask === "automation-engineer" && data.automationBrowserMode == null
      ? { automationBrowserMode: data.inspectBrowser === false ? "offline" : "read_only" } : {}),
    instructions: typeof data.instructions === "string" ? data.instructions
      : typeof data.prompt === "string" && data.prompt.trim() ? data.prompt : defaults.instructions };
}
