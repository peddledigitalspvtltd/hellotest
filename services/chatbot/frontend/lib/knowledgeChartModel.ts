// Pure chart arithmetic, kept apart from rendering so it can be tested without a DOM.

export type Slice = { label: string; value: number };

/**
 * Categorical colour has eight fixed slots and is never cycled. A ninth group is folded into "Other" for the
 * picture only; the data table beside the chart keeps every group.
 */
export function groupedSlices(slices: Slice[], slots: number): Slice[] {
  const positive = slices.filter(slice => slice.value > 0);
  if (positive.length <= slots) return positive;
  const ranked = [...positive].sort((left, right) => right.value - left.value);
  const keep = new Set(ranked.slice(0, slots - 1).map(slice => slice.label));
  const other = positive.filter(slice => !keep.has(slice.label)).reduce((sum, slice) => sum + slice.value, 0);
  return [...positive.filter(slice => keep.has(slice.label)), { label: "Other", value: other }];
}

export type StackedCategory = { label: string; segments: Slice[]; total: number };
export type StackedModel = { categories: StackedCategory[]; segmentLabels: string[]; maximum: number; dated: boolean };

const isoDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/** Segment order is the order of first appearance, so a colour follows its segment label in every bar. */
export function stackedColumns(items: Array<{ label: string; segments: Slice[] }>): StackedModel {
  const segmentLabels: string[] = [];
  for (const item of items) for (const segment of item.segments) if (!segmentLabels.includes(segment.label)) segmentLabels.push(segment.label);
  // "No X set" is the absence of a value, so it is drawn last, after the real values.
  segmentLabels.sort((left, right) => Number(/^No .+ set$/.test(left)) - Number(/^No .+ set$/.test(right)));
  const categories = items.map(item => ({
    label: item.label,
    segments: segmentLabels.map(label => ({ label, value: item.segments.find(segment => segment.label === label)?.value ?? 0 })),
    total: item.segments.reduce((sum, segment) => sum + segment.value, 0)
  }));
  const dated = categories.length >= 4 && categories.every((category, index) => isoDate(category.label) && (!index || category.label > categories[index - 1].label));
  return { categories, segmentLabels, maximum: Math.max(1, ...categories.map(category => category.total)), dated };
}

/** The next "round" axis maximum (1, 2, 5 x 10^n) at or above the value, so ticks read as plain numbers. */
export function niceMax(value: number): number {
  if (!(value > 0)) return 1;
  const exponent = 10 ** Math.floor(Math.log10(value));
  const fraction = value / exponent;
  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * exponent;
}

const csvCell = (cell: string) => {
  // A leading =, +, - or @ would run as a formula when the CSV is opened in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(cell) && !/^-?\d+(?:\.\d+)?$/.test(cell) ? `'${cell}` : cell;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export const csvFromRows = (rows: string[][]) => rows.map(row => row.map(csvCell).join(",")).join("\r\n");
