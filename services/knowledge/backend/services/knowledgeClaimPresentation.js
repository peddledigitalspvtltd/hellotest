"use strict";

// Structure for an answer, derived from the claims that already passed grounding.
//
// A model-proposed table is only accepted when each cell is a verbatim substring of its cited evidence, which a
// summary table never is, so a "show it as a table" request used to fall back to a paragraph. A claim is already
// validated against its evidence, so a table, list or numbered procedure built from claims cannot say anything the
// claims do not. Nothing here reads model output that was not validated first.

const asArray = value => Array.isArray(value) ? value : [];

const TABLE = /\b(?:tables?|tabular|tabulate[ds]?|in (?:a )?grid|spreadsheet)\b/i;
const NUMBERED = /\b(?:numbered (?:list|steps?)|step[- ]by[- ]step|steps? to|(?:list|give|show|what are) (?:me )?(?:the )?steps|walk ?through|instructions? (?:to|for|on))\b/i;
const BULLETS = /\b(?:bullet(?:ed)?(?: list| points| summary)?|in bullets|as a list|list form|point[- ]wise|pointwise)\b/i;
const PLAIN = /\b(?:as|in) (?:plain )?(?:text|prose|a paragraph)\b|\bwithout (?:a |any )?(?:chart|table|visual|list)/i;
const CHART = /\b(?:chart|plot|graph|pie|donut|doughnut|stack(?:ed)?)\b/i;

const formRequest = question => ({
  table: TABLE.test(question), numbered: NUMBERED.test(question), bullets: BULLETS.test(question),
  plain: PLAIN.test(question), chart: CHART.test(question)
});

const RECORD_WORD = "(?:test run|run|test case|case|story|defect|bug|sprint|release|requirement|result|suite|module|execution)";
const quotedPattern = new RegExp(`^(?:(?:the|a|an)\\s+)?(?:${RECORD_WORD}\\s+)?(?:\\[?[A-Z]{2,6}-\\d+\\]?\\s*)?["“‘']([^"”’'\\n]{2,140})["”’']\\s*[:,\\-–—]?\\s*(.*)$`, "is");
const displayIdPattern = new RegExp(`^(?:(?:the|a|an)\\s+)?(?:${RECORD_WORD}\\s+)?((?:AT|BUG|TC|TS|STORY|RUN|REQ|SPR)[-_]\\d+)\\s*[:,\\-–—]?\\s*(.*)$`, "i");

/** Item and remainder for a claim that leads with a quoted record name or a display id; null otherwise. */
function splitSubject(statement) {
  const text = String(statement || "").trim();
  const quoted = quotedPattern.exec(text) || displayIdPattern.exec(text);
  if (!quoted) return null;
  const item = String(quoted[1] || "").trim();
  const rest = String(quoted[2] || "").trim().replace(/^[:,\-–—]\s*/, "");
  return item && rest ? { item, rest: rest.charAt(0).toUpperCase() + rest.slice(1) } : null;
}

/** A table row per claim. A leading "Item" column appears only when every claim names its subject the same way. */
function claimsTable(claims) {
  const rows = asArray(claims).filter(claim => claim.statement && asArray(claim.evidence_ids).length).slice(0, 40);
  if (!rows.length) return null;
  const subjects = rows.map(claim => splitSubject(claim.statement));
  const itemised = rows.length >= 2 && subjects.every(Boolean);
  const columns = itemised ? [{ key: "item", label: "Item" }, { key: "finding", label: "Finding" }] : [{ key: "finding", label: "Finding" }];
  return {
    recommended_type: "TABLE",
    structured_payload: {
      columns,
      rows: rows.map((claim, index) => ({
        cells: itemised ? { item: subjects[index].item, finding: subjects[index].rest } : { finding: claim.statement },
        evidence_ids: claim.evidence_ids
      }))
    }
  };
}

function claimsList(claims, ordered) {
  const items = asArray(claims).filter(claim => claim.statement && claim.statement.length <= 2000 && asArray(claim.evidence_ids).length).slice(0, 40)
    .map(claim => ({ text: claim.statement, evidence_ids: claim.evidence_ids }));
  return items.length ? { recommended_type: "BULLET_LIST", structured_payload: { items, ...(ordered ? { ordered: true } : {}) } } : null;
}

const COLUMN_ORDER = ["display_id", "name", "title", "status", "result", "priority", "severity", "automation_status", "execution_mode", "created_at", "ended_at", "id"];
const columnLabel = key => key === "display_id" ? "ID" : String(key).replace(/_/g, " ").replace(/^./, first => first.toUpperCase()).slice(0, 120);
const cellText = value => ["string", "number", "boolean"].includes(typeof value) ? String(value).slice(0, 500) : "";

/**
 * One row per record, straight from an authorized record page the answer cited. A model that summarises five failed runs
 * in one claim leaves a table with one row; the page itself already holds each record's own values, so the table is
 * read from it. Every cell is a value of that page and cites it.
 * @returns a TABLE presentation, or null when the question did not ask for a table or no cited page holds several records.
 */
function recordsTable({ question, claims, evidence, current }) {
  if (!TABLE.test(String(question || "")) || PLAIN.test(String(question || "")) || current === "TABLE") return null;
  const cited = new Set(asArray(claims).flatMap(claim => asArray(claim.evidence_ids)));
  for (const source of asArray(evidence)) {
    if (!cited.has(source.evidence_id) || source.source_kind !== "live_project") continue;
    let page;
    try { page = JSON.parse(source.content); } catch { continue; }
    if (page?.evidence_type !== "authorized_record_projection" || !Array.isArray(page.rows) || page.rows.length < 2) continue;
    const rows = page.rows.filter(row => row && typeof row === "object").slice(0, 40);
    const shown = [...new Set(rows.flatMap(row => Object.keys(row)))].filter(key => rows.some(row => cellText(row[key])));
    // A record's readable ID (TC-12) replaces its internal UUID wherever the page carries both.
    const keys = shown.includes("display_id") ? shown.filter(key => key !== "id") : shown;
    const ordered = [...COLUMN_ORDER.filter(key => keys.includes(key)), ...keys.filter(key => !COLUMN_ORDER.includes(key))].slice(0, 6);
    if (!ordered.length || rows.length < 2) continue;
    return {
      recommended_type: "TABLE",
      structured_payload: {
        columns: ordered.map(key => ({ key, label: columnLabel(key) })),
        rows: rows.map(row => ({ cells: Object.fromEntries(ordered.map(key => [key, cellText(row[key])])), evidence_ids: [source.evidence_id] }))
      }
    };
  }
  return null;
}

/**
 * Chooses the form of an answer from what was asked and what the answer is.
 * @returns a presentation, or null when the existing presentation should stand.
 */
function claimPresentation({ question, claims, current, productGuide = false }) {
  const form = formRequest(String(question || ""));
  if (form.plain || !asArray(claims).length) return null;
  // A chart request is the exact-calculation path's to answer; a visual the model already earned stands.
  if (current && current !== "TEXT") return null;
  if (form.table) return claimsTable(claims);
  // A chart request the exact-calculation path could not draw (nothing to chart) still reads better as a list than a paragraph.
  // A procedure reads as numbered steps; so does any answer a reader asked to be step by step.
  if (form.numbered || productGuide && claims.length >= 2) return claimsList(claims, true);
  if (form.bullets) return claimsList(claims, false);
  // A dense paragraph of several findings is hard to scan: three or more claims become a list.
  return claims.length >= 3 ? claimsList(claims, false) : null;
}

module.exports = { claimPresentation, recordsTable, claimsTable, claimsList, formRequest, splitSubject };
