import type { KnowledgeAnswerContract, KnowledgeAssistantMessage, KnowledgeCitation } from "@hellotest/platform/frontend/src/types";
import { knowledgeCitationHref } from "@hellotest/platform/frontend/src/shared/lib/knowledgeCitation";
export { knowledgeCitationHref };

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown, maximum = 20_000) => typeof value === "string" ? value.slice(0, maximum) : "";
const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 100) : [];
const dropRawCitationTokens = (value: string, evidenceIds: string[]) => value.replace(/\[([A-Za-z0-9][A-Za-z0-9_.:-]*)\]/g, (token, id: string) => evidenceIds.includes(id) ? "" : token).trim();
export const KNOWLEDGE_CHARTS = ["BAR_CHART", "LINE_CHART", "PIE_CHART"] as const;
export const KNOWLEDGE_STACKED_CHART = "STACKED_BAR_CHART" as const;
export const KNOWLEDGE_PRESENTATIONS = ["TEXT", "BULLET_LIST", "TABLE", "TIMELINE", "COMPARISON", "RELATIONSHIP_GRAPH", "METRIC", "DOCUMENT_RESULTS", "IMAGE_RESULTS", ...KNOWLEDGE_CHARTS, KNOWLEDGE_STACKED_CHART] as const;
export type ValidatedKnowledgePresentation = { type: typeof KNOWLEDGE_PRESENTATIONS[number]; payload: Record<string, unknown> };
export type KnowledgeChartType = typeof KNOWLEDGE_CHARTS[number];
export type KnowledgeChartData = { title?: string; unit?: string; items: Array<{ label: string; value: number; evidence_ids: string[] }> };
export type KnowledgeStackedChartData = { title?: string; unit?: string; items: Array<{ label: string; segments: Array<{ label: string; value: number }>; evidence_ids: string[] }> };
export type KnowledgeBullet = { text: string; classification?: string; evidence_ids: string[] };
type KnowledgeClaim = { id: string; text: string; classification: string; evidenceIds: string[] };

const bulletMatchesClaim = (item: KnowledgeBullet, claim: KnowledgeClaim) => item.text === claim.text
  && item.evidence_ids.length === claim.evidenceIds.length && item.evidence_ids.every(id => claim.evidenceIds.includes(id))
  && claim.evidenceIds.every(id => item.evidence_ids.includes(id));

export const isKnowledgeChart = (type: string): type is KnowledgeChartType => KNOWLEDGE_CHARTS.some(chart => chart === type);
export const isKnowledgeStackedChart = (type: string): type is typeof KNOWLEDGE_STACKED_CHART => type === KNOWLEDGE_STACKED_CHART;
export const knowledgeClaimIsBlock = ({ text }: KnowledgeClaim) => /\n|^\s*(?:```|#{1,6}\s|[-*+]\s|\d+[.)]\s)/.test(text);

function knowledgeProseGroups(claims: KnowledgeClaim[], paragraphs: unknown) {
  const authored = Array.isArray(paragraphs) && paragraphs.length <= claims.length
    ? paragraphs.map(item => strings(record(item).claim_ids)) : [];
  const order = authored.flat();
  if (authored.every(group => group.length) && order.length === claims.length && new Set(order).size === order.length
    && claims.every((claim, index) => claim.id === order[index])) {
    let offset = 0;
    return authored.map(group => {
      const start = offset;
      offset += group.length;
      return claims.slice(start, offset);
    });
  }
  const groups: KnowledgeClaim[][] = [];
  let length = 0;
  for (const claim of claims) {
    const previous = groups[groups.length - 1];
    if (!previous || length + claim.text.length > 740 || knowledgeClaimIsBlock(claim)
      || knowledgeClaimIsBlock(previous[previous.length - 1]) || claim.classification !== previous[0].classification) {
      groups.push([claim]);
      length = claim.text.length;
    } else {
      previous.push(claim);
      length += claim.text.length;
    }
  }
  return groups;
}

export function knowledgeCitationLocation(citation: KnowledgeCitation) {
  const location = citation.location;
  if (location?.page) return `Page ${location.page}`;
  if (typeof location?.timestamp_start_ms === "number") {
    const seconds = Math.floor(location.timestamp_start_ms / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }
  return location?.heading || (location?.chunk_index !== undefined && location.chunk_index !== null ? `Passage ${location.chunk_index + 1}` : "");
}

export function validateKnowledgePresentation(input: unknown, evidenceIds: Set<string>, relationships: unknown = [], sources: KnowledgeCitation[] = []): ValidatedKnowledgePresentation {
  const presentation = record(input);
  const type = String(presentation.recommended_type || "TEXT").toUpperCase();
  const payload = record(presentation.structured_payload);
  const fallback: ValidatedKnowledgePresentation = { type: "TEXT", payload: {} };
  const evidence = (item: Record<string, unknown>) => {
    const ids = strings(item.evidence_ids);
    return Array.isArray(item.evidence_ids) && ids.length === item.evidence_ids.length && ids.length > 0 && ids.every((id) => evidenceIds.has(id));
  };
  if (!KNOWLEDGE_PRESENTATIONS.includes(type as typeof KNOWLEDGE_PRESENTATIONS[number])) return fallback;
  if (type === "BULLET_LIST") {
    if (!Array.isArray(payload.items) || !payload.items.length || payload.items.length > 100) return fallback;
    const items = payload.items.map(record);
    if (items.some(item => !evidence(item) || !dropRawCitationTokens(text(item.text, 5000), strings(item.evidence_ids))
      || item.classification !== undefined && item.classification !== "SUPPORTED" && item.classification !== "INTERPRETATION")) return fallback;
    if (payload.ordered !== undefined && typeof payload.ordered !== "boolean") return fallback;
    return { type, payload: { ordered: payload.ordered === true, items: items.map(item => ({ text: dropRawCitationTokens(text(item.text, 5000), strings(item.evidence_ids)), classification: item.classification, evidence_ids: strings(item.evidence_ids) })) } };
  }
  if (isKnowledgeChart(type)) {
    if (!Array.isArray(payload.items) || payload.items.length < (type === "LINE_CHART" ? 2 : 1) || payload.items.length > 60) return fallback;
    const items = payload.items.map(record);
    if (items.some(item => !evidence(item) || typeof item.label !== "string" || !item.label.trim() || item.label.length > 200
      || typeof item.value !== "number" || !Number.isFinite(item.value))) return fallback;
    const points = items.map(item => ({ label: (item.label as string).trim(), value: item.value as number, evidence_ids: strings(item.evidence_ids) }));
    if (type === "PIE_CHART" && (points.some(point => point.value < 0) || points.every(point => point.value === 0))) return fallback;
    return { type, payload: { title: text(payload.title, 200).trim(), unit: text(payload.unit, 60).trim(), items: points } };
  }
  if (type === KNOWLEDGE_STACKED_CHART) {
    if (!Array.isArray(payload.items) || !payload.items.length || payload.items.length > 30) return fallback;
    const items = payload.items.map(record);
    const label = (value: unknown) => typeof value === "string" && value.trim().length > 0 && value.length <= 200;
    const valid = items.every(item => evidence(item) && label(item.label) && Array.isArray(item.segments) && item.segments.length > 0 && item.segments.length <= 12
      && item.segments.map(record).every(segment => label(segment.label) && typeof segment.value === "number" && Number.isFinite(segment.value) && segment.value >= 0));
    if (!valid || items.every(item => (item.segments as unknown[]).map(record).every(segment => segment.value === 0))) return fallback;
    return { type, payload: { title: text(payload.title, 200).trim(), unit: text(payload.unit, 60).trim(), items: items.map(item => ({
      label: (item.label as string).trim(), evidence_ids: strings(item.evidence_ids),
      segments: (item.segments as unknown[]).map(record).map(segment => ({ label: (segment.label as string).trim(), value: segment.value as number }))
    })) } };
  }
  if (type === "TABLE" || type === "COMPARISON") {
    if (!Array.isArray(payload.columns) || !Array.isArray(payload.rows) || !payload.columns.length || !payload.rows.length || payload.columns.length > 12 || payload.rows.length > 100) return fallback;
    const columns = payload.columns.map(record).map((column) => ({ key: text(column.key, 100), label: text(column.label, 200) }));
    if (columns.some((column) => !column.key || !column.label) || new Set(columns.map((column) => column.key)).size !== columns.length) return fallback;
    const rows = payload.rows.map(record);
    if (rows.some((row) => !evidence(row) || columns.some((column) => typeof record(row.cells)[column.key] !== "string"))) return fallback;
    return { type, payload: { columns, rows: rows.map((row) => ({ cells: Object.fromEntries(columns.map((column) => [column.key, text(record(row.cells)[column.key], 5000)])), evidence_ids: strings(row.evidence_ids) })) } };
  }
  if (type === "TIMELINE" || type === "METRIC") {
    if (!Array.isArray(payload.items) || payload.items.length > 100) return fallback;
    const items = payload.items.map(record);
    const required = type === "TIMELINE" ? ["date", "title"] : ["label", "value"];
    if (items.some((item) => !evidence(item) || required.some((key) => typeof item[key] !== "string"))) return fallback;
    return { type, payload: { items: items.map((item) => ({ ...Object.fromEntries([...required, "description", "unit"].map((key) => [key, text(item[key], 5000)])), evidence_ids: strings(item.evidence_ids) })) } };
  }
  if (type === "DOCUMENT_RESULTS" || type === "IMAGE_RESULTS") {
    if (!Array.isArray(payload.items) || payload.items.length > 100) return fallback;
    if (payload.items.some((item) => !evidenceIds.has(String(record(item).evidence_id)))) return fallback;
    // Titles and URLs are read from authorized evidence by the renderer.
    return { type, payload: { items: payload.items.map((item) => ({ evidence_id: String(record(item).evidence_id) })) } };
  }
  if (type === "RELATIONSHIP_GRAPH") {
    if (!Array.isArray(payload.nodes) || !payload.nodes.length || !Array.isArray(payload.edges) || payload.nodes.length > 100 || payload.edges.length > 200) return fallback;
    const nodes = payload.nodes.map(record);
    const edges = payload.edges.map(record);
    const nodeIds = new Set(nodes.map((node) => text(node.id, 100)));
    const canonicalNode = (node: Record<string, unknown>) => sources.some(source => strings(node.evidence_ids).includes(source.evidence_id || source.id)
      && [source.canonical_id, source.source_id, source.evidence_id || source.id].includes(String(node.id)));
    const witnesses = Array.isArray(relationships) ? relationships.map(record) : [];
    const witnessed = (edge: Record<string, unknown>) => witnesses.some(witness => witness.source === edge.source && witness.target === edge.target && witness.type === edge.type
      && ["DETERMINISTIC", "SOURCE_EXPLICIT", "HUMAN_VERIFIED"].includes(String(witness.provenance_type))
      && evidence(witness) && strings(edge.evidence_ids).every(id => strings(witness.evidence_ids).includes(id)));
    if (nodes.some((node) => !text(node.id, 100) || !canonicalNode(node) || !text(node.label, 500) || !evidence(node)) || nodeIds.size !== nodes.length || edges.some((edge) => !nodeIds.has(String(edge.source)) || !nodeIds.has(String(edge.target)) || !evidence(edge) || !witnessed(edge))) return fallback;
    return { type, payload: { nodes: nodes.map((node) => ({ id: text(node.id, 100), label: text(node.label, 500), type: text(node.type, 100), evidence_ids: strings(node.evidence_ids) })), edges: edges.map((edge) => ({ source: text(edge.source, 100), target: text(edge.target, 100), type: text(edge.type, 100), evidence_ids: strings(edge.evidence_ids) })) } };
  }
  return fallback;
}

export function validateKnowledgeAnswer(message: KnowledgeAssistantMessage) {
  const contract = message.answer_contract || message.retrieval?.answer_contract;
  const packet = message.context_packet || message.retrieval?.context_packet;
  if (!contract || !["1.0", "AnswerContract.v1"].includes(contract.contract_version) || (contract.contract_type && contract.contract_type !== "AnswerContract")) return null;
  if (!Array.isArray(contract.claims) || typeof contract.status !== "string" || (typeof contract.summary !== "string" && typeof contract.answer?.summary !== "string")) return null;
  if (packet && !["1.0", "ContextPacket.v1"].includes(packet.contract_version)) return null;
  const packetEvidence = Array.isArray(packet?.evidence) ? packet.evidence : [];
  const citations = new Map<string, KnowledgeCitation>();
  for (const source of packetEvidence) {
    if (!source || typeof source !== "object") continue;
    if (source.visibility?.state && !["FULL", "PARTIAL"].includes(source.visibility.state.toUpperCase())) continue;
    const id = source.evidence_id || source.id;
    if (!id || typeof id !== "string") continue;
    const citation = (message.citations || []).find((item) => item && typeof item === "object" && (item.evidence_id || item.id) === id);
    citations.set(id, { ...citation, ...source, id, evidence_id: id, location: source.location || source.locator || citation?.location });
  }
  // Legacy packets did not carry evidence; their source IDs are the citation boundary.
  if (!Array.isArray(packet?.evidence) && contract.contract_version === "AnswerContract.v1") for (const source of message.citations || []) citations.set(source.evidence_id || source.id, source);
  const evidenceIds = new Set(citations.keys());
  const claims = (Array.isArray(contract.claims) ? contract.claims : []).slice(0, 100).filter((claim) => {
    if (!claim || typeof claim !== "object") return false;
    const ids = strings(claim.evidence_ids);
    return text(claim.text || claim.statement) && Array.isArray(claim.evidence_ids) && ids.length === claim.evidence_ids.length && ids.length > 0 && ids.every((id) => evidenceIds.has(id)) && ["SUPPORTED", "INTERPRETATION"].includes(claim.classification || "SUPPORTED");
  }).map((claim, index) => {
    const evidenceIds = strings(claim.evidence_ids);
    // The numbered source controls carry these exact references. Avoid
    // displaying a second, opaque citation token from older saved answers.
    const displayText = dropRawCitationTokens(text(claim.text || claim.statement), evidenceIds);
    return { id: claim.claim_id || `claim-${index}`, text: displayText, classification: claim.classification || "SUPPORTED", evidenceIds };
  });
  const rejectedClaims = Math.max(0, (contract.claims?.length || 0) - claims.length);
  const limitations = record(contract.limitations);
  const gaps = strings(contract.evidence_gaps);
  if (rejectedClaims) gaps.push(`${rejectedClaims} claim${rejectedClaims === 1 ? " was" : "s were"} omitted because its evidence could not be verified.`);
  const partial = String(limitations.retrieval_status).toUpperCase() === "PARTIAL" || limitations.authorization_partial === true || limitations.budget_partial === true || Number(limitations.unavailable_sources) > 0 || String(packet?.retrieval?.status).toUpperCase() === "PARTIAL" || packet?.coverage?.context_budget_exhausted === true || message.grounding_status === "partially_grounded" || rejectedClaims > 0;
  let presentation = validateKnowledgePresentation(contract.presentation, evidenceIds, packet?.relationships || packet?.relationship_evidence, [...citations.values()]);
  if (presentation.type === "BULLET_LIST") {
    const items = (presentation.payload.items as KnowledgeBullet[]).map(item => {
      const claim = claims.find(candidate => bulletMatchesClaim(item, candidate));
      return claim ? { ...item, classification: claim.classification } : null;
    });
    presentation = items.every(Boolean) ? { type: "BULLET_LIST", payload: { items, ordered: presentation.payload.ordered === true } } : { type: "TEXT", payload: {} };
  }
  // Further exact visuals for the other calculations a multi-part answer cites. One that fails validation is dropped.
  const additionalPresentations = (Array.isArray(contract.additional_presentations) ? contract.additional_presentations : []).slice(0, 3)
    .map(item => validateKnowledgePresentation(item, evidenceIds, packet?.relationships || packet?.relationship_evidence, [...citations.values()]))
    .filter(item => item.type !== "TEXT" && item.type !== "BULLET_LIST");
  return {
    additionalPresentations,
    summary: rejectedClaims ? "Some statements could not be verified against the returned evidence. The supported statements are shown below." : text(contract.answer?.summary || contract.summary),
    claims, proseGroups: knowledgeProseGroups(claims, contract.answer?.paragraphs), citations, gaps, partial,
    limitations: limitations as NonNullable<KnowledgeAnswerContract["limitations"]>,
    presentation,
    terminationReason: text(contract.termination_reason || packet?.retrieval?.termination_reason, 200)
  };
}

export function knowledgeAnswerEvidenceNotes(answer: NonNullable<ReturnType<typeof validateKnowledgeAnswer>>) {
  const { limitations } = answer;
  const evidenceNotes = [
    limitations.authorization_partial ? "Some source content is outside your access scope." : "",
    limitations.budget_partial ? "Retrieval stopped at its time or context limit." : "",
    limitations.stale_sources?.length ? `${limitations.stale_sources.length} source${limitations.stale_sources.length === 1 ? " may be" : "s may be"} out of date.` : "",
    limitations.unavailable_sources ? `${limitations.unavailable_sources} source${limitations.unavailable_sources === 1 ? " was" : "s were"} unavailable.` : "",
    ...answer.gaps,
    ...[...answer.citations.values()].filter(source => source.freshness?.current === false || source.freshness?.stale).map(source => {
      const effectiveFrom = source.freshness?.effective_from;
      const date = effectiveFrom && Number.isFinite(Date.parse(effectiveFrom)) ? ` · ${new Date(effectiveFrom).toLocaleDateString()}` : "";
      return `${source.title || source.label || "Source"} · ${source.freshness?.stale ? "May be out of date" : "Historical revision"}${date}`;
    })
  ].filter(Boolean);
  if (answer.partial && !evidenceNotes.length) evidenceNotes.push("The answer uses the authorized evidence available for this turn.");
  return [...new Set(evidenceNotes)];
}

export function structuredKnowledgeProse(answer: NonNullable<ReturnType<typeof validateKnowledgeAnswer>>) {
  const { type, payload } = answer.presentation;
  if (type === "TEXT") return { lead: [], details: [] };
  const bullets = type === "BULLET_LIST" ? payload.items as KnowledgeBullet[] : [];
  const supportsLead = type === "TABLE" || type === "COMPARISON" || isKnowledgeChart(type) || isKnowledgeStackedChart(type);
  const leadClaim = supportsLead ? answer.claims.find(claim => claim.classification === "INTERPRETATION" && claim.text.length <= 360
    && !knowledgeClaimIsBlock(claim) && !/\p{N}/u.test(claim.text)) : undefined;
  // A table built from claims shows each claim as a row, so repeating it under "Supporting details" adds nothing.
  const rows = type === "TABLE" ? (payload.rows as Array<{ cells: Record<string, string>; evidence_ids: string[] }>) : [];
  const comparable = (value: string) => value.toLowerCase().replace(/[\s.!?]+/g, " ").trim();
  const shownAsRow = (claim: { text: string; evidenceIds: string[] }) => rows.some(row => {
    const text = comparable(claim.text), finding = comparable(row.cells.finding || ""), item = comparable(row.cells.item || "");
    return Boolean(finding) && text.includes(finding) && (!item || text.includes(item)) && row.evidence_ids.every(id => claim.evidenceIds.includes(id));
  });
  const details = answer.proseGroups.map(group => group.filter(claim => claim !== leadClaim && !shownAsRow(claim) && !bullets.some(item => item.classification === claim.classification
    && bulletMatchesClaim(item, claim)))).filter(group => group.length);
  return { lead: leadClaim ? [[leadClaim]] : [], details };
}

export function knowledgeContextProvenance(message: KnowledgeAssistantMessage) {
  const answer = validateKnowledgeAnswer(message);
  const packet = message.context_packet || message.retrieval?.context_packet;
  if (!answer || !packet) return null;
  const evidence = [...answer.citations.values()];
  const supported = new Set(evidence.map(item => item.evidence_id || item.id));
  const rawRelationships = Array.isArray(packet.relationships) ? packet.relationships : Array.isArray(packet.relationship_evidence) ? packet.relationship_evidence : [];
  const relationships = rawRelationships.map(record).filter(edge => Array.isArray(edge.evidence_ids) && edge.evidence_ids.length
    && edge.evidence_ids.every(id => typeof id === "string" && supported.has(id))
    && ["DETERMINISTIC", "SOURCE_EXPLICIT", "HUMAN_VERIFIED"].includes(String(edge.provenance_type || "")));
  const receipt = packet.retrieval?.context_graph;
  const traceId = receipt?.status === "recorded" && typeof receipt.trace_id === "string" && receipt.trace_id.length <= 255 && !/[\u0000-\u001f]/.test(receipt.trace_id) ? receipt.trace_id : "";
  const retrieval = message.retrieval;
  const strategy = retrieval?.retrieval_strategy;
  const strategyLabel = (value?: string) => value === "graph_expand" ? "Expand witnessed graph links" : value === "hybrid_evidence" ? "Hybrid evidence retrieval" : "Not recorded";
  return {
    evidenceCount: evidence.length,
    sourceCount: new Set(evidence.map(item => item.source_id || item.id)).size,
    versionCount: new Set(evidence.filter(item => item.source_kind !== "live_project").map(item => item.document_id || item.knowledge_id).filter(Boolean)).size,
    liveCount: evidence.filter(item => item.source_kind === "live_project").length,
    relationshipCount: relationships.length,
    transport: retrieval?.context_transport === "mcp" ? "MCP · hellotest_context_build" : "Not recorded",
    planning: retrieval?.intent_planning_model_used === true || retrieval?.intent_planning_mode === "llm" ? "Model-assisted evidence plan"
      : retrieval?.intent_planning_model_used === false || retrieval?.intent_planning_mode === "standard" ? "Bounded project rules" : "Not recorded",
    contextHref: traceId ? `/knowledge?${new URLSearchParams({ view: "context", trace_id: traceId })}` : "",
    memory: traceId ? "Recorded task context" : receipt?.status === "unavailable" ? "Task context could not be recorded" : "Task context was not recorded",
    outcomeRecorded: Boolean(traceId && retrieval?.context_graph_outcome?.status === "recorded" && retrieval.context_graph_outcome.trace_id === traceId),
    requestedStrategy: strategy ? strategyLabel(strategy.requested) : "",
    appliedStrategy: strategy ? `${strategyLabel(strategy.applied)}${strategy.graph_expansion_status && strategy.graph_expansion_status !== "not_requested" ? ` · graph read ${strategy.graph_expansion_status}` : ""}` : ""
  };
}

export function knowledgeAnswerGrounding(message: KnowledgeAssistantMessage, answer = validateKnowledgeAnswer(message)) {
  const status = (message.answer_contract || message.retrieval?.answer_contract)?.status || message.status;
  if (status === "provider_unavailable" || message.grounding_status === "provider_unavailable") return "provider_unavailable";
  if (status === "refused" || message.grounding_status === "refused") return "refused";
  if (!answer) return message.grounding_status || "insufficient_context";
  if (!answer.claims.length) return "insufficient_context";
  return answer.partial || status === "insufficient_context" ? "partially_grounded" : "grounded";
}
