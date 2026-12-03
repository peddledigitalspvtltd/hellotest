import { IconTrash, IconX } from "@tabler/icons-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { editImportPreview, type ImportPreviewChange, type ImportPreviewData } from "../lib/editableImport";
import "./EditableImportPreview.css";

export type { ImportPreviewData } from "../lib/editableImport";

const ROW_HEIGHT = 44;
const COLUMN_WIDTH = 176;
const ROW_LABEL_WIDTH = 56;
const DELETE_WIDTH = 64;
const PREVIEW_LENGTH = 140;

type Editing = { sourceRow: number; column: number; value: string };

function previewWindow(count: number, offset: number, viewport: number, size: number, overscan: number) {
  const visible = Math.max(1, Math.ceil(viewport / size));
  const first = Math.max(0, Math.min(Math.floor(offset / size), count - visible));
  return { start: Math.max(0, first - overscan), end: Math.min(count, first + visible + overscan + 1) };
}

export function EditableImportPreview({ data, onChange, disabled = false, columnRemovalWarnings, onEditingChange }: {
  data: ImportPreviewData;
  onChange: (data: ImportPreviewData) => void;
  disabled?: boolean;
  columnRemovalWarnings?: Record<number, string>;
  onEditingChange?: (editing: boolean) => void;
}) {
  const titleId = useId();
  const editId = useId();
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [jump, setJump] = useState("");
  const [navigationError, setNavigationError] = useState("");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [confirmColumn, setConfirmColumn] = useState<number | null>(null);
  const [previous, setPrevious] = useState<ImportPreviewData | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);
  const confirmCancel = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLButtonElement | null>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const editCallback = useRef(onEditingChange);
  editCallback.current = onEditingChange;
  useEffect(() => () => editCallback.current?.(false), []);

  const { columns, labelCounts } = useMemo(() => {
    const width = data.rows.reduce((count, row) => Math.max(count, row.cells.length), data.headers.length);
    const counts = new Map<string, number>();
    for (const header of data.headers) {
      const label = header.trim();
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    return { columns: width, labelCounts: counts };
  }, [data]);

  const labelFor = (index: number) => {
    const heading = data.headers[index]?.trim();
    if (!heading) return index < data.headers.length ? `Unnamed column ${index + 1}` : `Extra column ${index + 1}`;
    return labelCounts.get(heading) === 1 ? heading : `${heading} (column ${index + 1})`;
  };

  const hasGrid = Boolean(data.rows.length && columns);
  // Keep the complete scrollbar range while rendering only nearby rows and columns.
  const rowWindow = previewWindow(data.rows.length, scroll.top, viewportSize.height - ROW_HEIGHT, ROW_HEIGHT, 8);
  const columnWindow = previewWindow(columns, scroll.left, viewportSize.width - ROW_LABEL_WIDTH - DELETE_WIDTH, COLUMN_WIDTH, 4);
  const leftGap = columnWindow.start * COLUMN_WIDTH;
  const rightGap = (columns - columnWindow.end) * COLUMN_WIDTH;
  const visibleRows = data.rows.slice(rowWindow.start, rowWindow.end);
  const visibleColumns = Array.from({ length: columnWindow.end - columnWindow.start }, (_, offset) => columnWindow.start + offset);
  const renderedColumnCount = visibleColumns.length + 2 + Number(leftGap > 0) + Number(rightGap > 0);
  const hasPendingEdit = Boolean(editing || confirmColumn !== null);
  const locked = disabled || hasPendingEdit;

  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const measure = () => setViewportSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    setScroll({ top: node.scrollTop, left: node.scrollLeft });
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasGrid]);

  useEffect(() => {
    if (hasPendingEdit) (editor.current || confirmCancel.current)?.focus();
    else if (previousFocus.current) {
      (previousFocus.current.isConnected ? previousFocus.current : viewport.current)?.focus();
      previousFocus.current = null;
    }
  }, [hasPendingEdit]);

  const clearPendingEdit = () => {
    setEditing(null);
    setConfirmColumn(null);
    onEditingChange?.(false);
  };

  const commit = (change: ImportPreviewChange, message: string) => {
    const next = editImportPreview(data, change);
    setPrevious(data);
    setAnnouncement(message);
    setNavigationError("");
    onChange(next);
    if (change.type !== "setCell") {
      previousFocus.current = null;
      requestAnimationFrame(() => undoButton.current?.focus());
    }
  };

  const removeColumn = (column: number) => {
    commit({ type: "removeColumn", column }, `${labelFor(column)} column removed.`);
    if (confirmColumn !== null) clearPendingEdit();
  };

  return <section className="editable-import" aria-labelledby={titleId} onKeyDown={event => {
    if (event.key === "Escape" && hasPendingEdit) {
      event.preventDefault();
      event.stopPropagation();
      clearPendingEdit();
    }
  }}>
    <header className="editable-import__toolbar">
      <div><h3 id={titleId} ref={heading} tabIndex={-1}>Edit import preview</h3><p className="muted">Select a cell to edit. Remove rows or columns to exclude them from this import.</p></div>
      {previous ? <button className="ghost-button compact" type="button" ref={undoButton} disabled={locked} onClick={() => {
        onChange(previous);
        setPrevious(null);
        setAnnouncement("Last change undone.");
        requestAnimationFrame(() => heading.current?.focus());
      }}>Undo last change</button> : null}
    </header>

    {editing ? <form className="editable-import__editor" onSubmit={event => {
      event.preventDefault();
      if (disabled) return;
      const previousValue = data.rows.find(row => row.sourceRow === editing.sourceRow)?.cells[editing.column];
      if (editing.value !== previousValue) commit({ type: "setCell", ...editing }, `${labelFor(editing.column)} updated in row ${editing.sourceRow}.`);
      clearPendingEdit();
    }}>
      <label htmlFor={editId}><strong>{labelFor(editing.column)} · Row {editing.sourceRow}</strong></label>
      <textarea id={editId} ref={editor} rows={4} value={editing.value} disabled={disabled} onChange={event => setEditing({ ...editing, value: event.target.value })}/>
      <div className="editable-import__actions"><button type="button" className="ghost-button compact" onClick={clearPendingEdit}>Cancel edit</button><button type="submit" className="primary-button compact" disabled={disabled}>Save value</button></div>
    </form> : null}

    {confirmColumn !== null ? <div className="editable-import__editor">
      <strong>Remove {labelFor(confirmColumn)}?</strong>
      <p>{columnRemovalWarnings?.[confirmColumn]}</p>
      <div className="editable-import__actions"><button type="button" className="ghost-button compact" ref={confirmCancel} onClick={clearPendingEdit}>Keep column</button><button type="button" className="primary-button compact" disabled={disabled} onClick={() => removeColumn(confirmColumn)}>Remove column</button></div>
    </div> : null}

    {hasGrid ? <div className="table-wrap editable-import__viewport" ref={viewport} tabIndex={0} role="region" aria-label="Scrollable import preview"
      style={{ scrollPaddingTop: ROW_HEIGHT, scrollPaddingLeft: ROW_LABEL_WIDTH, scrollPaddingRight: DELETE_WIDTH }}
      onScroll={event => {
        const { scrollTop: top, scrollLeft: left } = event.currentTarget;
        setScroll(current => current.top === top && current.left === left ? current : { top, left });
      }}>
      <table className="data-table editable-import__table" aria-label="Import preview values" aria-rowcount={data.rows.length + 1} aria-colcount={columns + 2}
        style={{ width: ROW_LABEL_WIDTH + columns * COLUMN_WIDTH + DELETE_WIDTH }}>
        <colgroup><col style={{ width: ROW_LABEL_WIDTH }}/>{leftGap ? <col style={{ width: leftGap }}/> : null}
          {visibleColumns.map(column => <col key={column} style={{ width: COLUMN_WIDTH }}/>)}
          {rightGap ? <col style={{ width: rightGap }}/> : null}<col style={{ width: DELETE_WIDTH }}/>
        </colgroup>
        <thead>
          <tr aria-rowindex={1} style={{ height: ROW_HEIGHT }}>
            <th scope="col" className="editable-import__row-label" aria-colindex={1}>Row</th>
            {leftGap ? <td className="editable-import__spacer" aria-hidden="true"/> : null}
            {visibleColumns.map(column => <th scope="col" key={column} aria-colindex={column + 2}>
              <div className="editable-import__column">
                <span title={labelFor(column)}>{labelFor(column)}</span>
                <button className="ghost-button compact editable-import__remove" type="button" aria-label={`Remove ${labelFor(column)} column`} title={`Remove ${labelFor(column)} column`} disabled={locked} onClick={event => {
                  if (!columnRemovalWarnings?.[column]) { removeColumn(column); return; }
                  previousFocus.current = event.currentTarget;
                  setConfirmColumn(column);
                  onEditingChange?.(true);
                }}><IconX size={15} aria-hidden="true"/></button>
              </div>
            </th>)}
            {rightGap ? <td className="editable-import__spacer" aria-hidden="true"/> : null}
            <th scope="col" className="editable-import__delete" aria-colindex={columns + 2}>Delete</th>
          </tr>
        </thead>
        <tbody>
          {rowWindow.start ? <tr aria-hidden="true"><td className="editable-import__spacer" colSpan={renderedColumnCount} style={{ height: rowWindow.start * ROW_HEIGHT }}/></tr> : null}
          {visibleRows.map((row, index) => <tr key={row.sourceRow} aria-rowindex={rowWindow.start + index + 2} style={{ height: ROW_HEIGHT }}>
            <th scope="row" className="editable-import__row-label" aria-colindex={1}>{row.sourceRow}</th>
            {leftGap ? <td className="editable-import__spacer" aria-hidden="true"/> : null}
            {visibleColumns.map(column => {
              const missing = column >= row.cells.length;
              const value = row.cells[column] ?? "";
              const display = value.length > PREVIEW_LENGTH ? `${value.slice(0, PREVIEW_LENGTH)}…` : value;
              return <td key={column} aria-colindex={column + 2}>
                <button type="button" className="editable-import__cell" title={display || undefined} aria-label={`Edit ${labelFor(column)}, row ${row.sourceRow}`} disabled={locked} onClick={event => {
                  previousFocus.current = event.currentTarget;
                  setEditing({ sourceRow: row.sourceRow, column, value });
                  onEditingChange?.(true);
                }}>{display.trim() ? display : <span className="muted">{missing ? "Missing" : "Empty"}</span>}</button>
              </td>;
            })}
            {rightGap ? <td className="editable-import__spacer" aria-hidden="true"/> : null}
            <td className="editable-import__delete" aria-colindex={columns + 2}>
              <button className="ghost-button compact editable-import__remove" type="button" aria-label={`Remove row ${row.sourceRow}`} title={`Remove row ${row.sourceRow}`} disabled={locked} onClick={() => commit({ type: "removeRow", sourceRow: row.sourceRow }, `Row ${row.sourceRow} removed.`)}><IconTrash size={16} aria-hidden="true"/></button>
            </td>
          </tr>)}
          {rowWindow.end < data.rows.length ? <tr aria-hidden="true"><td className="editable-import__spacer" colSpan={renderedColumnCount} style={{ height: (data.rows.length - rowWindow.end) * ROW_HEIGHT }}/></tr> : null}
        </tbody>
      </table>
    </div> : <p className="muted">{data.rows.length ? "No columns remain." : "No rows remain."}</p>}

    {hasGrid && data.rows.length * ROW_HEIGHT > viewportSize.height ? <div className="editable-import__footer">
      <form className="editable-import__pager" onSubmit={event => {
        event.preventDefault();
        if (locked) return;
        const index = data.rows.findIndex(row => row.sourceRow === Number(jump));
        if (index < 0) { setNavigationError("That source row is unavailable in the preview."); return; }
        if (viewport.current) viewport.current.scrollTop = index * ROW_HEIGHT;
        setNavigationError("");
      }}><label>Go to source row <input type="number" min="1" step="1" required value={jump} disabled={locked} onChange={event => setJump(event.target.value)}/></label><button type="submit" className="ghost-button compact" disabled={locked || !jump}>Go</button></form>
    </div> : null}
    {navigationError ? <small role="alert">{navigationError}</small> : null}
    {announcement ? <small role="status">{announcement}</small> : null}
  </section>;
}
