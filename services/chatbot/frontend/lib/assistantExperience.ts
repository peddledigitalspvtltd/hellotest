import type { KnowledgeAssistantMessage, KnowledgeAssistantSession } from "@hellotest/platform/frontend/src/types";
import { isKnowledgeChart, knowledgeAnswerEvidenceNotes, knowledgeCitationHref, structuredKnowledgeProse, validateKnowledgeAnswer, type KnowledgeBullet, type KnowledgeChartData } from "./knowledgeAnswer";

const searchable = (text: string) => text.normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase();

export function findAssistantConversations(sessions: KnowledgeAssistantSession[], query: string) {
  const terms = searchable(query).trim().split(/\s+/).filter(Boolean);
  return sessions.filter(session => session.status !== "archived" && terms.every(term => searchable(session.title || "Project conversation").includes(term))).slice(0, 200);
}

export function legacyAssistantBody(message: KnowledgeAssistantMessage) {
  const structure = message.retrieval?.answer_structure;
  const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  const citationIds = new Set((message.citations || []).map(citation => citation.evidence_id || citation.id));
  const clean = (value: unknown) => typeof value === "string" ? value.replace(/\[([A-Za-z0-9][A-Za-z0-9_.:-]*)\]/g, (token, id) => citationIds.has(id) ? "" : token).trim() : "";
  const primary = clean(message.content) || clean(structure?.summary);
  const notes = [...new Set([...strings(structure?.findings), ...strings(structure?.recommendations)].map(clean).filter(item => item && !primary.includes(item)))];
  const detail = notes.length > 1 ? notes.map(item => `- ${item.replace(/\s*\n\s*/g, " ")}`).join("\n") : notes[0];
  return { text: [primary, detail].filter(Boolean).join("\n\n"), gaps: [...new Set(strings(structure?.evidence_gaps).map(clean).filter(Boolean))] };
}

/** Copy what was actually displayed, excluding unsupported claims and inaccessible citations. */
export function assistantMessageMarkdown(message: KnowledgeAssistantMessage) {
  if (message.role === "user") return message.content;
  const answer = validateKnowledgeAnswer(message);
  if ((message.answer_contract || message.retrieval?.answer_contract) && !answer) return "This answer could not be exported because its evidence contract is unsupported.";
  const citations = answer ? Array.from(answer.citations.values()) : message.citations || [];
  const sections: string[] = [];
  const citationIndex = new Map(citations.map((source, index) => [source.evidence_id || source.id, index + 1]));
  const refs = (ids: string[] = []) => ids.filter(id => citationIndex.has(id)).map(id => ` [${citationIndex.get(id)}]`).join("");
  const attributed = (value: string, classification?: string) => `${classification === "INTERPRETATION" ? "Interpretation · " : ""}${value}`;
  const excerptsOnly = message.safety?.extractive_grounded_fallback === true;
  const appendNotes = (notes: string[]) => {
    if (notes.length) sections.push(`Evidence information\n${notes.map(note => `- ${note}`).join("\n")}`);
  };
  if (answer) {
    const { type, payload } = answer.presentation;
    const prose = (groups: typeof answer.proseGroups) => groups.map(group => group.map((claim, index) =>
      `${attributed(claim.text, index === 0 || claim.classification !== group[index - 1].classification ? claim.classification : undefined)}${refs(claim.evidenceIds)}`).join(" ")).join("\n\n");
    const structuredProse = !excerptsOnly ? structuredKnowledgeProse(answer) : { lead: [], details: [] };
    if (structuredProse.lead.length) sections.push(prose(structuredProse.lead));
    const cell = (value: unknown) => String(value ?? "").replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r\n?|\n/g, " ");
    const table = (headings: string[], rows: unknown[][]) => [headings, headings.map(() => "---"), ...rows].map(row => `| ${row.map(cell).join(" | ")} |`).join("\n");
    if (type === "TEXT" || excerptsOnly) {
      if (excerptsOnly) sections.push("Retrieved source excerpts. The model could not complete an answer.");
      sections.push(prose(answer.proseGroups) || answer.summary);
    } else if (type === "BULLET_LIST") {
      sections.push((payload.items as KnowledgeBullet[]).map((item, index) => `${payload.ordered === true ? `${index + 1}.` : "-"} ${attributed(item.text.replace(/\s*\n\s*/g, " "), item.classification)}${refs(item.evidence_ids)}`).join("\n"));
    } else if (isKnowledgeChart(type)) {
      const data = payload as KnowledgeChartData;
      if (data.title) sections.push(data.title);
      sections.push(table(["Category", data.unit ? `Value (${data.unit})` : "Value", "Evidence"], data.items.map(item => [item.label, item.value, refs(item.evidence_ids).trim()])));
    } else if (type === "TABLE" || type === "COMPARISON") {
      const columns = payload.columns as Array<{ key: string; label: string }>;
      const rows = payload.rows as Array<{ cells: Record<string, string>; evidence_ids: string[] }>;
      sections.push(table([...columns.map(column => column.label), "Evidence"], rows.map(row => [...columns.map(column => row.cells[column.key]), refs(row.evidence_ids).trim()])));
    } else if (type === "TIMELINE" || type === "METRIC") {
      const items = payload.items as Array<{ date?: string; title?: string; description?: string; label?: string; value?: string; unit?: string; evidence_ids: string[] }>;
      sections.push(items.map(item => `- ${[item.date, item.title || item.label, item.description || item.value, item.unit].filter(Boolean).join(" · ")}${refs(item.evidence_ids)}`).join("\n"));
    } else if (type === "RELATIONSHIP_GRAPH") {
      const nodes = payload.nodes as Array<{ id: string; label: string }>;
      const edges = payload.edges as Array<{ source: string; target: string; type: string; evidence_ids: string[] }>;
      sections.push(edges.map(edge => `- ${nodes.find(node => node.id === edge.source)?.label || edge.source} → ${edge.type.replace(/_/g, " ")} → ${nodes.find(node => node.id === edge.target)?.label || edge.target}${refs(edge.evidence_ids)}`).join("\n"));
    } else if (type === "DOCUMENT_RESULTS" || type === "IMAGE_RESULTS") {
      const items = payload.items as Array<{ evidence_id: string }>;
      sections.push(items.map(({ evidence_id }) => {
        const source = answer.citations.get(evidence_id);
        return `- ${source?.title || source?.label || "Source"}${refs([evidence_id])}`;
      }).join("\n"));
    }
    const extra = prose(structuredProse.details);
    if (extra) sections.push(`Supporting details\n${extra}`);
    appendNotes(knowledgeAnswerEvidenceNotes(answer));
  } else {
    const legacy = legacyAssistantBody(message);
    sections.push(legacy.text);
    appendNotes(legacy.gaps);
  }
  const sources = citations.map((source, index) => {
    const href = knowledgeCitationHref(source);
    return `${index + 1}. ${source.title || source.label || "Project source"}${href ? ` — ${href}` : ""}`;
  });
  if (sources.length) sections.push(`Sources\n${sources.join("\n")}`);
  return sections.filter(Boolean).join("\n\n");
}

/** Export the visible conversation and its actual citations, without model setup or credentials. */
export function assistantConversationMarkdown(messages: KnowledgeAssistantMessage[]) {
  return ["# HelloTest project conversation", ...messages.map(message => {
    return [`## ${message.role === "user" ? "You" : "HelloTest"}`, assistantMessageMarkdown(message),
      message.status && message.status !== "complete" ? `Turn status: ${message.status}` : ""].filter(Boolean).join("\n\n");
  })].join("\n\n") + "\n";
}
