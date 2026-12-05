import { useState, type ReactNode } from "react";
import { csvFromRows } from "../lib/knowledgeChartModel";
import { knowledgeInlineText } from "./KnowledgeFormattedText";

type Column = { key: string; label: string };
type Row = { cells: Record<string, string>; evidence_ids: string[] };

// Right-align a column only when every cell is a plain number, so identifiers and dates keep their reading order.
const isNumeric = (rows: Row[], key: string) => rows.length > 0 && rows.every(row => /^-?[\d,]*\.?\d+(?:\s?(?:ms|%))?$/.test((row.cells[key] || "").trim()));

export function KnowledgeTable({ columns, rows, label, evidenceLinks }: { columns: Column[]; rows: Row[]; label: string; evidenceLinks: (ids: string[]) => ReactNode }) {
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const numeric = new Set(columns.filter(column => isNumeric(rows, column.key)).map(column => column.key));
  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("unavailable");
      await navigator.clipboard.writeText(csvFromRows([columns.map(column => column.label), ...rows.map(row => columns.map(column => row.cells[column.key] ?? ""))]));
      setCopied("done");
    } catch { setCopied("failed"); }
    setTimeout(() => setCopied("idle"), 2000);
  };
  return <div className="knowledge-answer-table">
    <div aria-label={label} className="knowledge-answer-table-scroll" role="region" tabIndex={0}>
      <table>
        <thead><tr>{columns.map(column => <th className={numeric.has(column.key) ? "is-numeric" : undefined} key={column.key} scope="col">{column.label}</th>)}<th scope="col">Evidence</th></tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index}>{columns.map(column => <td className={numeric.has(column.key) ? "is-numeric" : undefined} key={column.key}>{knowledgeInlineText(row.cells[column.key])}</td>)}<td>{evidenceLinks(row.evidence_ids)}</td></tr>)}</tbody>
      </table>
    </div>
    <div className="knowledge-answer-table-foot"><span>{rows.length} row{rows.length === 1 ? "" : "s"}</span>
      <button onClick={() => void copy()} type="button">{copied === "done" ? "Copied CSV" : copied === "failed" ? "Copy unavailable" : "Copy CSV"}</button></div>
  </div>;
}
