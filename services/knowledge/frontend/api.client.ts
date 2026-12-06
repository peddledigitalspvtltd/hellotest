import type { KnowledgeCollection, KnowledgeIngestion, KnowledgeIngestionRequest, KnowledgeIngestionResponse, KnowledgeOverview, KnowledgeSearchFilters, KnowledgeSearchMode, KnowledgeSearchResponse, KnowledgeSource, KnowledgeSourceDetail, KnowledgeSourceRevision } from "@hellotest/platform/frontend/src/types";
import { request, requestBlob, requestForm, toQueryString } from "@hellotest/platform/frontend/src/lib/httpClient";
import { AI_REQUEST_TIMEOUT_MS } from "@hellotest/platform/frontend/src/platform/lib/requestTimeout";



export type KnowledgeRefresh = {
  project_id: string; enabled: boolean; interval_ms: number; status: string; requested: boolean;
  last_completed_at?: string; last_error?: string | null;
  last_result: { scanned?: number; queued?: number; unchanged?: number; inaccessible?: number; missing?: number; stale?: number; repaired?: number; pending?: number; deleted?: number };
};
export type KnowledgeGraphNode = { id: string; source_id: string; kind: string; ref_id: string; title: string; aliases: string[]; alias_revision?: string; metadata?: Record<string, unknown>; observed_at?: string; source_version?: string | number; source_status?: string; valid_from?: string | null; valid_to?: string | null };
export type KnowledgeGraphEvidence = { chunk_id: string; source_id: string; title: string; content: string; citation: { id: string; document_id?: string; source_version?: string } };
export type KnowledgeGraphEdge = { id: string; source: string; target: string; type: string; provenance_type: string; depth?: number; evidence_ids: string[]; observed_at?: string; valid_from?: string | null; valid_to?: string | null; confidence?: number | null; metadata?:Record<string,unknown> };
export type KnowledgeGraph = {
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
  evidence: KnowledgeGraphEvidence[];
  limitations: { partial: boolean; budget_reached?: boolean; fanout_reached?: boolean; token_budget_reached?: boolean; gaps: string[] };
  stats: { node_count: number; edge_count: number; evidence_count: number; frontier_queries: number };
};
export type ContextGraphTrace = { id: string; trace_id: string; feature_id: string; app_type_id?: string | null; recorded_at: string; evidence_count: number; context_packet_id?: string | null; task_ref?: string | null; session_id?: string | null; status: string };
export type ContextGraphNode = { id: string; kind: string; title: string; source_id?: string; observed_at?: string; metadata?: Record<string, unknown> };
export type ContextGraph = {
  contract_type: 'ContextGraph'; schema_version: string; trace: ContextGraphTrace;
  nodes: ContextGraphNode[]; edges: KnowledgeGraphEdge[];
  timeline: Array<{id: string; type: string; status: string; label: string; occurred_at: string; recorded_at?:string; rationale?: string; reference_id?: string; node_id?: string}>;
  evidence?: KnowledgeGraphEvidence[];
  stats?: {node_count: number; edge_count: number; evidence_count?: number};
  limitations: {partial: boolean; gaps: string[]; [key: string]: unknown};
};
export type ContextGraphHealth = { schema_version:'context-health/1'; project_id:string; generated_at:string; window_days:number;
  observations:{trace_count?:number;selected_evidence_count?:number;submitted_evidence_count?:number;cited_evidence_count?:number;citation_observation_rate?:number|null;
    retrieval_status?:Record<string,number>;cohort_available:boolean;partial:boolean};
  query_classes:Array<{query_class:string;trace_count:number;selected_evidence_count:number;submitted_evidence_count:number;cited_evidence_count:number;citation_observation_rate:number|null;retrieval_status:Record<string,number>}>;
  sources:Array<{source_id:string|null;source_title:string;source_kind:string;trace_count:number;selected_evidence_count:number;submitted_evidence_count:number;cited_evidence_count:number;citation_observation_rate:number|null;retrieval_status:Record<string,number>}>;
  privacy:{minimum_distinct_actors:number;metrics_suppressed:boolean;rule:string};limitations:string[]};
export type KnowledgeGraphHub = { id: string; kind: string; ref_id: string; title: string; connections: number };
export type KnowledgeGraphOverview = {
  schema_version: string; project_id: string; generated_at: string;
  total_records: number; connected_records: number; total_relationships: number;
  records: Array<{ kind: string; count: number }>; relationships: Array<{ type: string; count: number }>;
  hubs: KnowledgeGraphHub[]; waiting_links: number;
  refresh: { enabled: boolean; interval_ms: number; status: string; next_at: string | null; last_completed_at: string | null; scanned: number; unchanged: number; queued: number } | null;
  limitations: { visible_records_only: boolean };
};
export type KnowledgeGraphCandidate = { id: string; source_title: string; target_title: string; relation_type: string; excerpt: string; source_id: string; document_id: string; document_version: number; chunk_id: string; review_revision: string };
export const knowledgeApi = {
knowledgeRepo: {
graph: {
  schema: (projectId: string) => request<{ schema_version: string; node_kinds: string[]; relation_types: string[]; relation_definitions?: Record<string, {label?: string; description: string}>; limits: Record<string, number> }>(`/projects/${projectId}/knowledge/graph`),
  overview: (projectId: string, appTypeId?: string, options?: { signal?: AbortSignal }) => request<KnowledgeGraphOverview>(`/projects/${projectId}/knowledge/graph/overview${appTypeId ? `?app_type_id=${encodeURIComponent(appTypeId)}` : ""}`, { signal: options?.signal }),
  resolve: (projectId: string, identifiers: string[], options?: { signal?: AbortSignal }) => request<{ nodes: KnowledgeGraphNode[]; unresolved: string[]; ambiguous: boolean; partial: boolean }>(`/projects/${projectId}/knowledge/graph/resolve`, { method: "POST", body: JSON.stringify({ identifiers }), signal: options?.signal }),
  expand: (projectId: string, seeds: string[], hops: number, options?: { signal?: AbortSignal }) => request<KnowledgeGraph>(`/projects/${projectId}/knowledge/graph/expand`, { method: "POST", body: JSON.stringify({ seeds, hops, fanout: 5, max_nodes: 60, max_edges: 80, max_evidence: 20, token_budget: 4000 }), signal: options?.signal }),
  reconcile: (projectId: string, cursor?: string) => request<{ processed: number; next_cursor: string | null }>(`/projects/${projectId}/knowledge/graph/reconcile`, { method: "POST", body: JSON.stringify({ cursor }) }),
  aliases: (projectId: string, nodeId: string, aliases: string[], expectedRevision: string) => request<{ node: KnowledgeGraphNode; alias_revision: string }>(`/projects/${projectId}/knowledge/graph/nodes/${encodeURIComponent(nodeId)}/aliases`, { method: "PUT", body: JSON.stringify({ aliases, expected_revision: expectedRevision }) }),
  candidates: (projectId: string, options?: { signal?: AbortSignal }) => request<{ candidates: KnowledgeGraphCandidate[]; truncated: boolean }>(`/projects/${projectId}/knowledge/graph/candidates`, { signal: options?.signal }),
  extract: (projectId: string, nodeIds: string[]) => request<{ candidates: Array<{ id: string }>; rejected: number; truncated: boolean }>(`/projects/${projectId}/knowledge/graph/extract`, { method: "POST", body: JSON.stringify({ node_ids: nodeIds }) }, AI_REQUEST_TIMEOUT_MS),
  review: (projectId: string, edgeId: string, decision: "approve" | "reject", expectedRevision: string) => request<{ id: string; status: string }>(`/projects/${projectId}/knowledge/graph/candidates/${encodeURIComponent(edgeId)}/review`, { method: "POST", body: JSON.stringify({ decision, expected_revision: expectedRevision }) })
},
contextGraph: {
  health: (projectId:string, filters:{app_type_id?:string;days?:number}={}, options?:{signal?:AbortSignal}) => request<ContextGraphHealth>(`/projects/${projectId}/knowledge/context-graph/health${toQueryString(filters)}`,{signal:options?.signal}),
  list: (projectId: string, filters: {app_type_id?: string; feature_id?: string; from?: string; to?: string; limit?: number; cursor?: string} = {}, options?: {signal?: AbortSignal}) => request<{schema_version: string; project_id: string; items: ContextGraphTrace[]; next_cursor: string | null}>(`/projects/${projectId}/knowledge/context-graph${toQueryString(filters)}`, {signal: options?.signal}),
  explore: (projectId: string, traceId: string, appTypeId?: string, options?: {signal?: AbortSignal}) => request<ContextGraph>(`/projects/${projectId}/knowledge/context-graph/explore`, {method: 'POST', body: JSON.stringify({trace_id: traceId, ...(appTypeId ? {app_type_id: appTypeId} : {})}), signal: options?.signal})
},
refresh: {
  get: (projectId: string) => request<KnowledgeRefresh>(`/projects/${projectId}/knowledge/refresh`),
  run: (projectId: string) => request<KnowledgeRefresh>(`/projects/${projectId}/knowledge/refresh`, { method: "POST" }),
  configure: (projectId: string, input: { enabled: boolean; interval_ms: number }) => request<KnowledgeRefresh>(`/projects/${projectId}/knowledge/refresh`, { method: "PUT", body: JSON.stringify(input) })
},
list: (projectId: string, options?: { signal?: AbortSignal }) => request<any[]>(`/projects/${projectId}/knowledge`, { signal: options?.signal }),
overview: (projectId: string, options?: { signal?: AbortSignal }) =>
      request<KnowledgeOverview>(`/projects/${projectId}/knowledge/overview`, { signal: options?.signal }),
search: (input: {
      project_id: string;
      query: string;
      mode?: KnowledgeSearchMode;
      intent_aware?: boolean;
      integration_id?: string;
      limit?: number;
      filters?: KnowledgeSearchFilters;
    }, options?: { signal?: AbortSignal }) => request<KnowledgeSearchResponse>("/knowledge/search", {
      method: "POST",
      body: JSON.stringify(input),
      signal: options?.signal
    }, AI_REQUEST_TIMEOUT_MS),
sources: (projectId: string, options?: { includeArchived?: boolean; signal?: AbortSignal }) =>
      request<KnowledgeSource[]>(`/knowledge/sources${toQueryString({ project_id: projectId, include_archived: options?.includeArchived || undefined })}`, { signal: options?.signal }),
sourceDetail: (id: string, query?: { revision_id?: string; as_of?: string }) =>
      request<KnowledgeSourceDetail>(`/knowledge/sources/${id}${toQueryString(query)}`),
sourceRevisions: (id: string) =>
      request<{ source_id: string; canonical_id?: string; revisions: KnowledgeSourceRevision[]; historical_access?: boolean }>(`/knowledge/sources/${id}/revisions`),
deleteSource: (id: string) =>
      request<{ deleted: boolean; id: string; retained_history?: boolean }>(`/knowledge/sources/${id}`, { method: "DELETE" }),
downloadSource: (id: string) => requestBlob(`/knowledge/sources/${id}/file`),
contextPackage: (projectId: string, query?: { app_type_id?: string; query?: string; asset_type?: string; priority?: string }) =>
      request<{ project_id: string; knowledge: any[]; related_context?: any[] }>(
        `/projects/${projectId}/knowledge/context-package${toQueryString(query)}`
      ),
create: (projectId: string, input: any) => request<any>(`/projects/${projectId}/knowledge`, { method: "POST", body: JSON.stringify(input) }),
update: (projectId: string, id: string, input: any) => request<any>(`/projects/${projectId}/knowledge/${id}`, { method: "PUT", body: JSON.stringify(input) }),
delete: (projectId: string, id: string) => request<{ success: boolean }>(`/projects/${projectId}/knowledge/${id}`, { method: "DELETE" }),
ingestions: {
      create: (input: KnowledgeIngestionRequest, options?: { idempotencyKey?: string }) =>
        request<KnowledgeIngestionResponse>("/knowledge/ingestions", {
          method: "POST",
          body: JSON.stringify(input),
          headers: options?.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : undefined
        }),
      upload: (input: KnowledgeIngestionRequest, file: File, extractedText?: string, options?: { idempotencyKey?: string }) => {
        const formData = new FormData();
        formData.set("file", file);
        formData.set("project_id", input.project_id);
        if (input.app_type_id) formData.set("app_type_id", input.app_type_id);
        if (input.collection_id) formData.set("collection_id", input.collection_id);
        if (input.title) formData.set("title", input.title);
        if (input.chunking) formData.set("chunking", JSON.stringify(input.chunking));
        if (input.inputs?.length) formData.set("inputs", JSON.stringify(input.inputs));
        if (input.selected_records) formData.set("selected_records", JSON.stringify(input.selected_records));
        if (extractedText?.trim()) formData.set("extracted_text", extractedText.trim());
        return requestForm<KnowledgeIngestionResponse>("/knowledge/ingestions", formData, options);
      },
      get: (id: string) => request<KnowledgeIngestion>(`/knowledge/ingestions/${id}`),
      retry: (id: string) => request<KnowledgeIngestionResponse>(`/knowledge/ingestions/${id}/retry`, { method: "POST" })
    },
collections: {
      list: (projectId: string, options?: { signal?: AbortSignal }) =>
        request<KnowledgeCollection[]>(`/knowledge/collections${toQueryString({ project_id: projectId })}`, { signal: options?.signal }),
      get: (id: string) => request<KnowledgeCollection>(`/knowledge/collections/${id}`),
      create: (input: { project_id: string; app_type_id?: string | null; name: string; description?: string; color?: string }) =>
        request<KnowledgeCollection>("/knowledge/collections", {
          method: "POST",
          body: JSON.stringify(input)
        }),
      update: (id: string, input: Partial<Pick<KnowledgeCollection, "name" | "description" | "color" | "is_active">>) =>
        request<KnowledgeCollection>(`/knowledge/collections/${id}`, {
          method: "PUT",
          body: JSON.stringify(input)
        }),
      delete: (id: string) => request<{ deleted: boolean; id?: string }>(`/knowledge/collections/${id}`, { method: "DELETE" }),
      addSources: (id: string, sourceIds: string[]) =>
        request<KnowledgeCollection>(`/knowledge/collections/${id}/sources`, {
          method: "POST",
          body: JSON.stringify({ source_ids: sourceIds })
        }),
      removeSources: (id: string, sourceIds: string[]) =>
        request<KnowledgeCollection>(`/knowledge/collections/${id}/sources`, {
          method: "DELETE",
          body: JSON.stringify({ source_ids: sourceIds })
        })
    } }
};
