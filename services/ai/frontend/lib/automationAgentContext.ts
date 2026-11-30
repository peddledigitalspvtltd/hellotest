import type { SmartContextSelection } from "../components/SmartContextWorkbench";

export type AutomationAgentSelection = {
  scopes: string[];
  inputs: Record<string, string>;
  smart: SmartContextSelection | null;
  integrationId: string;
};

export function automationAgentSelection(): AutomationAgentSelection {
  return { scopes: ["automation", "test-cases", "stories", "runs", "knowledge"], inputs: {}, smart: null, integrationId: "" };
}

export function automationAgentRequest(value: AutomationAgentSelection) {
  return {
    context_scopes: value.scopes,
    inputs: value.inputs,
    smart_context: value.smart ? {
      query: value.smart.query,
      source_ids: value.smart.sourceIds,
      source_kinds: value.smart.sourceKinds,
      reviewed_context: value.smart.contextText
    } : undefined
  };
}
