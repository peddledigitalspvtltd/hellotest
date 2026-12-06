"use strict";

const { CHART_TYPES } = require("./knowledgeChartGrounding");

const citations = ids => ids.map(id => `[${id}]`).join(" ");
const paragraphPrefix = paragraph => paragraph.classification === "INTERPRETATION" ? "Interpretation: " : "";
const renderParagraph = paragraph => `${paragraphPrefix(paragraph)}${paragraph.text} ${citations(paragraph.evidence_ids)}`;
const isBlock = value => /\n|^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s)/.test(value);

// Compose the explanatory text from the accepted claims in model-selected order.
// Copies, exports and the UI all refer to the same presentation and evidence.
function groupParagraphs(claims) {
  const paragraphs = [];
  for (const claim of claims) {
    const trailing = paragraphs.at(-1);
    if (trailing?.classification === claim.classification && trailing.text.length + claim.statement.length < 800
      && !isBlock(trailing.text) && !isBlock(claim.statement)) {
      trailing.text += `${/[.!?]$/.test(trailing.text) ? " " : ". "}${claim.statement}`;
      trailing.evidence_ids = [...new Set([...trailing.evidence_ids, ...claim.evidence_ids])];
      trailing.claim_ids.push(claim.claim_id);
    } else {
      paragraphs.push({ text: claim.statement, evidence_ids: [...claim.evidence_ids], claim_ids: [claim.claim_id], classification: claim.classification });
    }
  }
  return paragraphs;
}

const tableCell = value => String(value ?? "").replace(/\r?\n/g, " ").replace(/\|/g, "\\|");

// Copies and exports carry every visual as text, so nothing the screen shows is lost.
function renderPresentation({ recommended_type: type, structured_payload: payload }) {
  if (type === "BULLET_LIST") return payload.items.map((item, index) => `${payload.ordered ? `${index + 1}.` : "-"} ${item.text} ${citations(item.evidence_ids)}`).join("\n");
  if (type === "TABLE" || type === "COMPARISON") {
    const headings = [...payload.columns.map(column => tableCell(column.label)), "Evidence"];
    return [headings, headings.map(() => "---"), ...payload.rows.map(row => [...payload.columns.map(column => tableCell(row.cells[column.key])), citations(row.evidence_ids)])]
      .map(row => `| ${row.join(" | ")} |`).join("\n");
  }
  if (type === "STACKED_BAR_CHART") {
    const total = item => item.segments.reduce((sum, segment) => sum + segment.value, 0);
    return [payload.title, ...payload.items.map(item => `- ${item.label} · ${item.segments.filter(segment => segment.value).map(segment => `${segment.label} ${segment.value}`).join(", ")} (total ${total(item)}) ${citations(item.evidence_ids)}`)]
      .filter(Boolean).join("\n");
  }
  if (CHART_TYPES.has(type)) {
    return [payload.title, ...payload.items.map(item => `- ${item.label} · ${item.value}${payload.unit ? ` ${payload.unit}` : ""} ${citations(item.evidence_ids)}`)]
      .filter(Boolean).join("\n");
  }
  return "";
}

function renderAnswerBody(contract) {
  const { recommended_type: type } = contract.presentation;
  if (type !== "TEXT") {
    const visuals = [contract.presentation, ...(contract.additional_presentations || [])].map(renderPresentation).filter(Boolean);
    if (visuals.length) return visuals.join("\n\n");
  }
  const paragraphs = contract.answer?.paragraphs;
  return paragraphs?.length ? paragraphs.map(renderParagraph).join("\n\n") : [contract.summary, ...contract.findings.slice(2)].filter(Boolean).join("\n\n");
}

module.exports = { groupParagraphs, renderParagraph, renderAnswerBody };
