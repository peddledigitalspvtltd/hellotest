export type ApiSourceFormat = 'auto' | 'postman' | 'har' | 'curl' | 'openapi';
export type ApiSourceRequest = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
  url: string;
  headers: Array<{ key: string; value: string }>;
  query_params?: Array<{ key: string; value: string }>;
  cookies?: Array<{ key: string; value: string }>;
  auth?: { type:'bearer' | 'basic' | 'api_key' | 'oauth2_ref' | 'none'; credential_reference?:string; location?:'header' | 'query'; key_name?:string };
  body_mode: 'none' | 'json' | 'text' | 'xml' | 'form';
  body: string | null;
  validations: Array<{kind:'status' | 'json_path' | 'json_schema' | 'header' | 'header_present' | 'body_contains' | 'body_not_contains'; expected?:string; target?:string; operator?:'eq' | 'ne'}>;
  captures: Array<{path: string; parameter: string}>;
  timeout_ms: number;
  follow_redirects: boolean;
};
export type ApiSourceDraftStep = {
  step_order: number;
  step_type: 'api';
  action: string;
  expected_result: string;
  api_request: ApiSourceRequest;
};
export type ApiAutomationSourceResult = {
  title: string;
  description: string;
  source_format: Exclude<ApiSourceFormat, 'auto'>;
  steps: ApiSourceDraftStep[];
  parameter_values: Record<string,string>;
  private_parameter_names: string[];
  warnings: string[];
};
export const API_SOURCE_LIMITS: Readonly<{maxBytes:number; maxRequests:number; maxDepth:number; maxArchiveBytes:number; maxArchiveEntries:number}>;
export function readApiSourceFile(file: {name:string; size:number; text():Promise<string>; arrayBuffer():Promise<ArrayBuffer>}): Promise<string>;
export function parseApiSourceIntake(source: string, options?: {format?: ApiSourceFormat}): ApiAutomationSourceResult;
