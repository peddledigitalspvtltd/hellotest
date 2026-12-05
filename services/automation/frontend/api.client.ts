import { request } from "@hellotest/platform/frontend/src/lib/httpClient";
import type { AutomationCaseType } from "@hellotest/platform/frontend/src/types";



export type AutomationAuthoringState = { case_id:string;state:'idle'|'building'|'recording'|'conflict';build:{activity_id:string;status:string;phase?:string}|null;recording:{activity_id:string;status:string;phase?:string}|null;can_build:boolean;can_record:boolean };
export type CodegenImportPreview = {
  ready: boolean;
  title?: string;
  start_url?: string;
  sections: Array<{ step_type: "web"; step_order: number; action: string; expected_result: string; automation_code: string; source_line: number }>;
  diagnostics: Array<{ code: string; line: number; column: number; message: string }>;
  required_parameters: string[];
  requires_base_url?: boolean;
};

export const automationApi = {
  previewCodegenImport: (appTypeId: string, caseType: AutomationCaseType, source: string) =>
    request<CodegenImportPreview>("/automation/codegen/preview", {
      method: "POST",
      body: JSON.stringify({ app_type_id: appTypeId, automation_case_type: caseType, source }),
      cache: "no-store"
    }),
  browserPreflight: (input: {
    case_id: string; start_url: string; test_environment_id?: string; test_configuration_id?: string; test_data_set_id?: string;
    test_suite_id?: string; integration_id?: string;
  }, signal?: AbortSignal) => request<{status:"ready";browser:"reachable";environment?:{id:string;name:string};pending_parameter_references?:string[]}>('/automation/browser-preflight', {
    method: 'POST', body: JSON.stringify(input), signal
  }, 90_000),
  authoringState: (caseId:string, signal?:AbortSignal) => request<AutomationAuthoringState>(`/test-cases/${encodeURIComponent(caseId)}/automation/authoring-state`,{signal,cache:'no-store'}),
localAgent: {
    status: () =>
      request<{
        launch_supported: boolean;
        web: { ready: boolean; base_url: string | null; health?: Record<string, unknown> | null; code?: string; message?: string };
        mobile: { ready: boolean; base_url: string | null; health?: Record<string, unknown> | null };
        appium: { ready: boolean; base_url: string | null; health?: Record<string, unknown> | null };
        recommended: {
          web_public_base_url: string;
          mobile_public_base_url: string;
          appium_server_url: string;
        };
      }>("/local-agent/status"),
    start: (input?: { target?: "playwright" | "web" }) =>
      request<{
        started: boolean;
        launch_supported: boolean;
        already_running?: boolean;
        base_url?: string;
        pid?: number;
        message: string;
      }>("/local-agent/start", {
        method: "POST",
        body: JSON.stringify(input || {})
      })
  }
};

