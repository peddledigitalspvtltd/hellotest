import { memo } from "react";
import type { KnowledgeAssistantMessage, KnowledgeCitation } from "@hellotest/platform/frontend/src/types";
import { isKnowledgeChart, isKnowledgeStackedChart, knowledgeAnswerEvidenceNotes, knowledgeCitationHref, knowledgeCitationLocation, knowledgeClaimIsBlock, structuredKnowledgeProse, validateKnowledgeAnswer, type KnowledgeBullet, type KnowledgeChartData, type KnowledgeStackedChartData } from "../lib/knowledgeAnswer";
import { KnowledgeChart } from "./KnowledgeChart";
import { KnowledgeTable } from "./KnowledgeTable";
import { KnowledgeFormattedText, knowledgeInlineText } from "./KnowledgeFormattedText";

export const KnowledgeAnswer = memo(function KnowledgeAnswer({ message, answer = validateKnowledgeAnswer(message), onEvidenceOpen }: {
  message: KnowledgeAssistantMessage;
  answer?: ReturnType<typeof validateKnowledgeAnswer>;
  onEvidenceOpen: (citation: KnowledgeCitation, messageId: string) => void;
}) {
  if (!answer) return null;
  const sources = Array.from(answer.citations.values());
  const excerptsOnly = message.safety?.extractive_grounded_fallback === true;
  const productGuide = message.retrieval?.context_route?.query_category === "tool_help";
  const evidenceLinks = (ids: string[]) => <span className="knowledge-claim-citations">{ids.map((id) => {
    const citation = answer.citations.get(id);
    if (!citation) return null;
    const href = knowledgeCitationHref(citation);
    const number = sources.findIndex((source) => (source.evidence_id || source.id) === id) + 1;
    const title = [citation.title || citation.label || "Source", knowledgeCitationLocation(citation)].filter(Boolean).join(" · ");
    return href && !href.startsWith("/knowledge-repo?") ? <a aria-label={`Source ${number}: ${title}`} href={href} key={id} rel="noreferrer" target={href.startsWith("/") ? undefined : "_blank"} title={title}>[{number}]</a> : <button aria-label={`Show source ${number}: ${title}`} key={id} onClick={() => onEvidenceOpen(citation, message.id)} title={title} type="button">[{number}]</button>;
  })}</span>;
  const { type, payload } = answer.presentation;
  const structured = !excerptsOnly && type !== "TEXT";
  const visual = ({ type, payload }: { type: string; payload: Record<string, unknown> }) => {
    const tableColumns = (payload.columns || []) as Array<{ key: string; label: string }>;
    const tableRows = (payload.rows || []) as Array<{ cells: Record<string, string>; evidence_ids: string[] }>;
    const items = (payload.items || []) as Array<{ date: string; title: string; description?: string; label: string; value: string; unit?: string; evidence_ids: string[]; evidence_id: string }>;
    const bullets = type === "BULLET_LIST" ? (payload.items as KnowledgeBullet[]) : [];
    const nodes = (payload.nodes || []) as Array<{ id: string; label: string; type: string; evidence_ids: string[] }>;
    const edges = (payload.edges || []) as Array<{ source: string; target: string; type: string; evidence_ids: string[] }>;
    return <>
      {bullets.length ? (() => {
        // One label for a list that is wholly interpretation; a mixed list marks only the items that are.
        const allInterpreted = bullets.length >= 3 && bullets.every(item => item.classification === "INTERPRETATION");
        const List = payload.ordered === true ? "ol" : "ul";
        return <>
          {allInterpreted ? <p className="knowledge-answer-list-note">{interpretation("INTERPRETATION")}of the cited evidence</p> : null}
          <List className={payload.ordered === true ? "knowledge-answer-steps" : "knowledge-answer-bullets"}>{bullets.map((item, index) => <li key={index}>
            {allInterpreted ? null : interpretation(item.classification)}{knowledgeInlineText(item.text)}{evidenceLinks(item.evidence_ids)}
          </li>)}</List>
        </>;
      })() : null}
      {isKnowledgeChart(type) ? <KnowledgeChart type={type} data={payload as KnowledgeChartData} evidenceLinks={evidenceLinks} /> : null}
      {isKnowledgeStackedChart(type) ? <KnowledgeChart type={type} data={payload as KnowledgeStackedChartData} evidenceLinks={evidenceLinks} /> : null}
      {["TABLE", "COMPARISON"].includes(type) ? <KnowledgeTable columns={tableColumns} evidenceLinks={evidenceLinks} label={type === "COMPARISON" ? "Evidence comparison" : "Evidence table"} rows={tableRows} /> : null}
      {type === "TIMELINE" ? <ol className="knowledge-answer-timeline">{items.map((item, index) => <li key={index}><time>{item.date}</time><div><strong>{item.title}</strong>{item.description ? <p>{item.description}</p> : null}{evidenceLinks(item.evidence_ids)}</div></li>)}</ol> : null}
      {type === "METRIC" ? <dl className="knowledge-answer-metrics">{items.map((item, index) => <div key={index}><dt>{item.label}</dt><dd><strong>{item.value} {item.unit}</strong>{evidenceLinks(item.evidence_ids)}</dd></div>)}</dl> : null}
      {type === "RELATIONSHIP_GRAPH" ? <ul className="knowledge-answer-relationships">{edges.map((edge, index) => <li key={index}><span>{nodes.find((node) => node.id === edge.source)?.label}</span><span aria-label="relationship"> → {edge.type.replace(/_/g, " ").toLowerCase()} → </span><span>{nodes.find((node) => node.id === edge.target)?.label}</span>{evidenceLinks(edge.evidence_ids)}</li>)}</ul> : null}
      {["DOCUMENT_RESULTS", "IMAGE_RESULTS"].includes(type) ? <ul className="knowledge-answer-documents">{items.map((item) => { const source = answer.citations.get(item.evidence_id); return source ? <li key={item.evidence_id}><strong>{source.title || source.label || "Source"}</strong><span>{knowledgeCitationLocation(source)}</span>{evidenceLinks([item.evidence_id])}</li> : null; })}</ul> : null}
    </>;
  };
  const evidenceNotes = knowledgeAnswerEvidenceNotes(answer);
  const interpretation = (classification?: string) => classification === "INTERPRETATION" ? <strong className="knowledge-interpretation-label">Interpretation </strong> : null;
  const prose = (groups: typeof answer.proseGroups) => <div className="knowledge-answer-paragraphs">{groups.map((group, index) =>
    group.some(knowledgeClaimIsBlock) ? <div key={index}>{group.map(claim => <div key={claim.id}>
      {interpretation(claim.classification)}<KnowledgeFormattedText softWrap text={claim.text} />{evidenceLinks(claim.evidenceIds)}
    </div>)}</div> : <p key={index}>{group.map((claim, claimIndex) => <span key={claim.id}>
      {claimIndex > 0 ? " " : null}{(claimIndex === 0 || claim.classification !== group[claimIndex - 1].classification) ? interpretation(claim.classification) : null}
      <span>{knowledgeInlineText(claim.text)}</span>{evidenceLinks(claim.evidenceIds)}
    </span>)}</p>
  )}</div>;
  const { lead, details: supplementalClaims } = structured ? structuredKnowledgeProse(answer) : { lead: [], details: [] };
  return <div className="knowledge-validated-answer" aria-label="Evidence-linked answer">
    <section aria-label={productGuide ? "Product guide" : "Response"} className="knowledge-answer-response">
      {productGuide ? <strong className="knowledge-answer-guide-label">Product guide</strong> : null}
      {excerptsOnly ? answer.claims.length
        ? <details className="knowledge-answer-limitations"><summary>Retrieved excerpts · {answer.claims.length}</summary>{answer.claims.map(claim => <blockquote key={claim.id}><KnowledgeFormattedText text={claim.text} />{evidenceLinks(claim.evidenceIds)}</blockquote>)}</details>
        : <KnowledgeFormattedText className="knowledge-answer-summary" softWrap text={answer.summary} /> : null}
      {!structured && !excerptsOnly ? answer.claims.length ? prose(answer.proseGroups) : answer.summary ? <KnowledgeFormattedText className="knowledge-answer-summary" softWrap text={answer.summary} /> : null : null}
      {lead.length ? prose(lead) : null}
      {structured ? visual(answer.presentation) : null}
      {structured ? answer.additionalPresentations.map((item, index) => <div className="knowledge-answer-extra" key={index}>{visual(item)}</div>) : null}
    </section>
    {supplementalClaims.length ? <details className="knowledge-answer-limitations"><summary>Supporting details</summary>{prose(supplementalClaims)}</details> : null}
    {evidenceNotes.length ? <details className="knowledge-answer-limitations"><summary>Evidence information · {evidenceNotes.length}</summary><ul>{evidenceNotes.map((gap, index) => <li key={index}>{gap}</li>)}</ul></details> : null}
  </div>;
});
