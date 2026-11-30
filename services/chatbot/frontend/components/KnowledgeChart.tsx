import { useEffect, useRef, type ReactNode } from "react";
import type { KnowledgeChartData, KnowledgeChartType } from "../lib/knowledgeAnswer";

const chartNames = { BAR_CHART: "Bar chart", LINE_CHART: "Line chart", PIE_CHART: "Pie chart" };
const numberFormat = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 21 });
const percentFormat = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const scaleValues = (items: KnowledgeChartData["items"]) => {
  const scale = Math.max(...items.map(item => Math.abs(item.value))) || 1;
  return items.map(item => item.value / scale);
};
const numberLabel = (value: number, unit?: string) => {
  const magnitude = Math.abs(value);
  const numeric = magnitude >= 1e15 || (magnitude > 0 && magnitude < 1e-6) ? value.toString() : numberFormat.format(value);
  return unit === "%" ? `${numeric}%` : unit ? `${numeric} ${unit}` : numeric;
};

function PieChart({ data }: { data: KnowledgeChartData }) {
  const values = scaleValues(data.items);
  const total = values.reduce((sum, value) => sum + value, 0);
  let end = 0;
  const slices = values.map((value, index) => {
    const share = value / total;
    const start = end;
    end = Math.min(100, end + share * 100);
    return { color: `hsl(${(180 + index * 137.508) % 360} 55% 45%)`, start, end, share };
  });
  const segments = slices.filter(slice => slice.share > 0);
  const stops = segments.map((slice, index) => `${slice.color} ${slice.start}% ${index === segments.length - 1 ? 100 : slice.end}%`);
  return <div className="knowledge-chart-pie-layout">
    <div aria-hidden="true" className="knowledge-chart-pie" style={{ background: `conic-gradient(${stops.join(", ")})` }} />
    <ul className="knowledge-chart-legend">
      {data.items.map((item, index) => <li key={index}>
        <span aria-hidden="true" className="knowledge-chart-swatch" style={{ background: slices[index].color }} />
        <span>{item.label}</span>
        <strong>{slices[index].share > 0 && slices[index].share < .001 ? "<0.1%" : percentFormat.format(slices[index].share)}</strong>
      </li>)}
    </ul>
  </div>;
}

function BarChart({ data }: { data: KnowledgeChartData }) {
  const values = scaleValues(data.items);
  const min = Math.min(0, ...values);
  const range = Math.max(0, ...values) - min || 1;
  const baseline = -min / range * 100;
  return <ul className="knowledge-chart-bars">{data.items.map((item, index) => {
    const position = (values[index] - min) / range * 100;
    return <li key={index}>
      <span>{item.label}</span><strong>{numberLabel(item.value, data.unit)}</strong>
      <div aria-hidden="true" className="knowledge-chart-bar-track">
        <span className="knowledge-chart-bar" style={{ left: `${Math.min(position, baseline)}%`, width: `${Math.abs(position - baseline)}%` }} />
        <span className="knowledge-chart-bar-zero" style={{ left: `${baseline}%` }} />
      </div>
    </li>;
  })}</ul>;
}

function LineChart({ data }: { data: KnowledgeChartData }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const values = scaleValues(data.items);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const paint = () => {
      const { width, height } = node.getBoundingClientRect();
      if (!width || !height) return;
      const density = window.devicePixelRatio || 1;
      node.width = Math.round(width * density);
      node.height = Math.round(height * density);
      const ctx = node.getContext("2d");
      if (!ctx) return;
      const color = getComputedStyle(node).color;
      const points = values.map((value, index) => [
        6 + index * (width - 12) / (values.length - 1),
        min === max ? height / 2 : 6 + (max - value) / (max - min) * (height - 12)
      ]);
      ctx.scale(density, density);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.beginPath();
      points.forEach(([x, y], index) => index ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
      ctx.stroke();
      for (const [x, y] of points) {
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    paint();
    const resize = new ResizeObserver(paint);
    resize.observe(node);
    const theme = new MutationObserver(paint);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => { resize.disconnect(); theme.disconnect(); };
  }, [data]);
  const values = data.items.map(item => item.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  return <div aria-hidden="true" className="knowledge-chart-line">
    <div className="knowledge-chart-y-axis"><span>{numberLabel(max, data.unit)}</span>{max !== min ? <span>{numberLabel(min, data.unit)}</span> : null}</div>
    <canvas className="knowledge-chart-canvas" ref={canvas} />
    <div className="knowledge-chart-x-axis"><span>{data.items[0].label}</span><span>{data.items[data.items.length - 1].label}</span></div>
  </div>;
}

export function KnowledgeChart({ type, data, evidenceLinks }: {
  type: KnowledgeChartType;
  data: KnowledgeChartData;
  evidenceLinks: (ids: string[]) => ReactNode;
}) {
  const label = data.title ? `${chartNames[type]}: ${data.title}` : chartNames[type];
  return <figure aria-label={label} className="knowledge-answer-chart">
    {data.title ? <figcaption>{data.title}</figcaption> : null}
    {type === "PIE_CHART" ? <PieChart data={data} /> : type === "LINE_CHART" ? <LineChart data={data} /> : <BarChart data={data} />}
    <details className="knowledge-chart-data">
      <summary>View chart data</summary>
      <div aria-label="Chart data" className="knowledge-answer-table-scroll" role="region" tabIndex={0}>
        <table><thead><tr><th scope="col">Category</th><th scope="col">{data.unit ? `Value (${data.unit})` : "Value"}</th><th scope="col">Evidence</th></tr></thead>
          <tbody>{data.items.map((item, index) => <tr key={index}><th scope="row">{item.label}</th><td>{numberLabel(item.value)}</td><td>{evidenceLinks(item.evidence_ids)}</td></tr>)}</tbody>
        </table>
      </div>
    </details>
  </figure>;
}
