import { useState, type ReactNode } from "react";
import type { KnowledgeChartData, KnowledgeChartType, KnowledgeStackedChartData } from "../lib/knowledgeAnswer";
import { csvFromRows, groupedSlices, niceMax, stackedColumns } from "../lib/knowledgeChartModel";
import "./KnowledgeChart.css";

const chartNames = { BAR_CHART: "Bar chart", LINE_CHART: "Line chart", PIE_CHART: "Pie chart" };
const numberFormat = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 21 });
const compactFormat = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const percentFormat = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const numberLabel = (value: number, unit?: string) => {
  const magnitude = Math.abs(value);
  const numeric = magnitude >= 1e15 || (magnitude > 0 && magnitude < 1e-6) ? value.toString() : numberFormat.format(value);
  return unit === "%" ? `${numeric}%` : unit ? `${numeric} ${unit}` : numeric;
};
const shareLabel = (share: number) => share > 0 && share < .001 ? "<0.1%" : percentFormat.format(share);
// Colour follows the category's position in its own fixed order; slots are never cycled (see groupedSlices).
const slot = (index: number) => `var(--viz-${(index % 8) + 1})`;

// Light fills (aqua, yellow, magenta) need dark text to stay legible inside a segment.
const ink = (index: number) => [2, 3, 4].includes(index % 8) ? "#1b2332" : "#fff";

function Legend({ labels }: { labels: string[] }) {
  return <ul aria-label="Legend" className="knowledge-chart-legend">{labels.map((label, index) => <li key={label}>
    <span aria-hidden="true" className="knowledge-chart-swatch" style={{ background: slot(index) }} />{label}
  </li>)}</ul>;
}

function DonutChart({ data }: { data: KnowledgeChartData }) {
  const slices = groupedSlices(data.items.map(item => ({ label: item.label, value: item.value })), 8);
  const total = slices.reduce((sum, slice) => sum + slice.value, 0) || 1;
  const radius = 54;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return <div className="knowledge-chart-donut-layout">
    <svg aria-hidden="true" className="knowledge-chart-donut" viewBox="0 0 140 140">
      <circle className="knowledge-chart-donut-track" cx="70" cy="70" fill="none" r={radius} strokeWidth="22" />
      {slices.map((slice, index) => {
        const length = slice.value / total * circumference;
        const arc = <circle cx="70" cy="70" fill="none" key={slice.label} r={radius} stroke={slot(index)} strokeDasharray={`${Math.max(0, length - (slices.length > 1 ? 2 : 0))} ${circumference}`}
          strokeDashoffset={-offset} strokeWidth="22" transform="rotate(-90 70 70)"><title>{`${slice.label}: ${numberLabel(slice.value, data.unit)} (${shareLabel(slice.value / total)})`}</title></circle>;
        offset += length;
        return slice.value > 0 ? arc : null;
      })}
      <text className="knowledge-chart-donut-total" textAnchor="middle" x="70" y="68">{compactFormat.format(total)}</text>
      <text className="knowledge-chart-donut-caption" textAnchor="middle" x="70" y="84">{data.unit || "total"}</text>
    </svg>
    <ul aria-label="Breakdown" className="knowledge-chart-breakdown">{slices.map((slice, index) => <li key={slice.label}>
      <span aria-hidden="true" className="knowledge-chart-swatch" style={{ background: slot(index) }} />
      <span className="knowledge-chart-breakdown-label">{slice.label}</span>
      <strong>{numberLabel(slice.value)}</strong><small>{shareLabel(slice.value / total)}</small>
    </li>)}</ul>
  </div>;
}

function BarChart({ data }: { data: KnowledgeChartData }) {
  const maximum = Math.max(...data.items.map(item => Math.abs(item.value))) || 1;
  const hasNegative = data.items.some(item => item.value < 0);
  return <ul className="knowledge-chart-bars">{data.items.map((item, index) => {
    const width = Math.abs(item.value) / maximum * (hasNegative ? 50 : 100);
    return <li key={index}>
      <span className="knowledge-chart-bar-label" title={item.label}>{item.label}</span><strong>{numberLabel(item.value, data.unit)}</strong>
      <div aria-hidden="true" className="knowledge-chart-bar-track">
        <span className={`knowledge-chart-bar${item.value < 0 ? " is-negative" : ""}`} style={{ left: `${hasNegative ? (item.value < 0 ? 50 - width : 50) : 0}%`, width: `${width}%` }} />
        {hasNegative ? <span className="knowledge-chart-bar-zero" /> : null}
      </div>
    </li>;
  })}</ul>;
}

const W = 520;
const H = 190;
const PAD = { left: 40, right: 12, top: 12, bottom: 26 };

function Axes({ max, min = 0, unit, children }: { max: number; min?: number; unit?: string; children: ReactNode }) {
  const ticks = [max, (max + min) / 2, min];
  const y = (value: number) => PAD.top + (max - value) / ((max - min) || 1) * (H - PAD.top - PAD.bottom);
  return <svg aria-hidden="true" className="knowledge-chart-svg" preserveAspectRatio="xMidYMid meet" viewBox={`0 0 ${W} ${H}`}>
    {ticks.map(tick => <g key={tick}>
      <line className="knowledge-chart-grid" x1={PAD.left} x2={W - PAD.right} y1={y(tick)} y2={y(tick)} />
      <text className="knowledge-chart-tick" textAnchor="end" x={PAD.left - 6} y={y(tick) + 3}>{compactFormat.format(tick)}{unit === "%" ? "%" : ""}</text>
    </g>)}
    {children}
  </svg>;
}

function LineChart({ data }: { data: KnowledgeChartData }) {
  const values = data.items.map(item => item.value);
  const max = Math.max(0, ...values) === Math.min(0, ...values) ? 1 : Math.max(...values, 0);
  const min = Math.min(0, ...values);
  const x = (index: number) => PAD.left + index * (W - PAD.left - PAD.right) / Math.max(1, values.length - 1);
  const y = (value: number) => PAD.top + (max - value) / ((max - min) || 1) * (H - PAD.top - PAD.bottom);
  const labelIndexes = [...new Set([0, Math.floor((values.length - 1) / 2), values.length - 1])];
  const points = values.map((value, index) => `${x(index)},${y(value)}`).join(" ");
  return <Axes max={max} min={min} unit={data.unit}>
    <polygon className="knowledge-chart-area" points={`${x(0)},${y(Math.max(min, 0))} ${points} ${x(values.length - 1)},${y(Math.max(min, 0))}`} />
    <polyline className="knowledge-chart-line-path" fill="none" points={points} />
    {values.map((value, index) => <circle className="knowledge-chart-point" cx={x(index)} cy={y(value)} key={index} r="3.5"><title>{`${data.items[index].label}: ${numberLabel(value, data.unit)}`}</title></circle>)}
    {labelIndexes.map(index => <text className="knowledge-chart-tick" key={index} textAnchor={index === 0 ? "start" : index === values.length - 1 ? "end" : "middle"} x={x(index)} y={H - 8}>{data.items[index].label}</text>)}
  </Axes>;
}

function StackedChart({ data }: { data: KnowledgeStackedChartData }) {
  const model = stackedColumns(data.items);
  const color = (label: string) => slot(model.segmentLabels.indexOf(label));
  const tip = (category: string, label: string, value: number) => `${category} · ${label}: ${numberLabel(value, data.unit)}`;
  if (model.dated) {
    // Dated categories read as a trend: vertical columns along a shared baseline.
    const max = niceMax(model.maximum);
    const slotWidth = (W - PAD.left - PAD.right) / model.categories.length;
    const barWidth = Math.max(4, Math.min(28, slotWidth - 4));
    const y = (value: number) => PAD.top + (max - value) / max * (H - PAD.top - PAD.bottom);
    const labelEvery = Math.ceil(model.categories.length / 6);
    return <>
      <Legend labels={model.segmentLabels} />
      <Axes max={max}>
        {model.categories.map((category, index) => {
          let base = 0;
          const left = PAD.left + index * slotWidth + (slotWidth - barWidth) / 2;
          return <g key={category.label}>
            {category.segments.map(segment => {
              const top = y(base + segment.value);
              const rect = segment.value > 0 ? <rect className="knowledge-chart-segment" fill={color(segment.label)} height={Math.max(0, y(base) - top)} key={segment.label} rx="2" width={barWidth} x={left} y={top}><title>{tip(category.label, segment.label, segment.value)}</title></rect> : null;
              base += segment.value;
              return rect;
            })}
            {index % labelEvery === 0 ? <text className="knowledge-chart-tick" textAnchor="middle" x={left + barWidth / 2} y={H - 8}>{category.label.slice(5)}</text> : null}
          </g>;
        })}
      </Axes>
    </>;
  }
  return <>
    <Legend labels={model.segmentLabels} />
    <ul className="knowledge-chart-stacks">{model.categories.map(category => <li key={category.label}>
      <span className="knowledge-chart-bar-label" title={category.label}>{category.label}</span><strong>{numberLabel(category.total, data.unit)}</strong>
      <div aria-hidden="true" className="knowledge-chart-stack-track">
        <div className="knowledge-chart-stack-fill" style={{ width: `${category.total / model.maximum * 100}%` }}>
        {category.segments.filter(segment => segment.value > 0).map(segment => <span className="knowledge-chart-segment" key={segment.label} style={{ background: color(segment.label), color: ink(model.segmentLabels.indexOf(segment.label)), flexGrow: segment.value }} title={tip(category.label, segment.label, segment.value)}>
          {segment.value / model.maximum >= .08 ? segment.value : null}
        </span>)}
        </div>
      </div>
    </li>)}</ul>
  </>;
}

function CopyCsv({ rows }: { rows: string[][] }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return <button className="knowledge-chart-copy" onClick={async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("unavailable");
      await navigator.clipboard.writeText(csvFromRows(rows));
      setState("copied");
    } catch { setState("failed"); }
    setTimeout(() => setState("idle"), 2000);
  }} type="button">{state === "copied" ? "Copied CSV" : state === "failed" ? "Copy unavailable" : "Copy CSV"}</button>;
}

export function KnowledgeChart({ type, data, evidenceLinks }: {
  type: KnowledgeChartType | "STACKED_BAR_CHART";
  data: KnowledgeChartData | KnowledgeStackedChartData;
  evidenceLinks: (ids: string[]) => ReactNode;
}) {
  const stacked = type === "STACKED_BAR_CHART";
  const name = stacked ? "Stacked bar chart" : chartNames[type];
  const label = data.title ? `${name}: ${data.title}` : name;
  const stackedData = data as KnowledgeStackedChartData;
  const flat = data as KnowledgeChartData;
  const model = stacked ? stackedColumns(stackedData.items) : null;
  const header = stacked && model ? ["Category", ...model.segmentLabels, "Total"] : ["Category", data.unit ? `Value (${data.unit})` : "Value"];
  const rows = stacked && model
    ? model.categories.map(category => [category.label, ...model.segmentLabels.map(segment => String(category.segments.find(item => item.label === segment)?.value ?? 0)), String(category.total)])
    : flat.items.map(item => [item.label, String(item.value)]);
  return <figure aria-label={label} className={`knowledge-answer-chart${stacked ? " is-stacked" : ""}`}>
    {data.title ? <figcaption>{data.title}</figcaption> : null}
    {stacked ? <StackedChart data={stackedData} /> : type === "PIE_CHART" ? <DonutChart data={flat} /> : type === "LINE_CHART" ? <LineChart data={flat} /> : <BarChart data={flat} />}
    <details className="knowledge-chart-data">
      <summary>View chart data</summary>
      <div aria-label="Chart data" className="knowledge-answer-table-scroll" role="region" tabIndex={0}>
        <table><thead><tr>{header.map(column => <th key={column} scope="col">{column}</th>)}<th scope="col">Evidence</th></tr></thead>
          <tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, cellIndex) => cellIndex === 0 ? <th key={cellIndex} scope="row">{cell}</th> : <td key={cellIndex}>{cell}</td>)}
            <td>{evidenceLinks((stacked ? stackedData.items[index] : flat.items[index]).evidence_ids)}</td></tr>)}</tbody>
        </table>
      </div>
      <CopyCsv rows={[header, ...rows]} />
    </details>
  </figure>;
}
