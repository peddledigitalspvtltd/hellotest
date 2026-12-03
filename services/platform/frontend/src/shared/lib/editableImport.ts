export type ImportPreviewData = {
  headers: string[];
  rows: Array<{ sourceRow: number; cells: string[] }>;
};

export type ImportPreviewChange =
  | { type: "setCell"; sourceRow: number; column: number; value: string }
  | { type: "removeRow"; sourceRow: number }
  | { type: "removeColumn"; column: number };

export function editImportPreview(data: ImportPreviewData, change: ImportPreviewChange): ImportPreviewData {
  if (change.type === "removeRow") {
    return { ...data, rows: data.rows.filter(row => row.sourceRow !== change.sourceRow) };
  }
  if (change.type === "removeColumn") {
    const withoutColumn = (values: string[]) => values.length > change.column
      ? values.filter((_, column) => column !== change.column)
      : values;
    return {
      headers: withoutColumn(data.headers),
      rows: data.rows.map(row => ({ ...row, cells: withoutColumn(row.cells) }))
    };
  }
  return {
    ...data,
    rows: data.rows.map(row => {
      if (row.sourceRow !== change.sourceRow) return row;
      const cells = row.cells.slice();
      while (cells.length <= change.column) cells.push("");
      cells[change.column] = change.value;
      return { ...row, cells };
    })
  };
}
