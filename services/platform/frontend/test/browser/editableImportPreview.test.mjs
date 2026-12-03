import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { rm, writeFile } from "node:fs/promises";
import test from "node:test";

const require = createRequire(new URL("../../../../../testengine/backend/package.json", import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { expect } = require("playwright/test");
const root = new URL("../../", import.meta.url);
const fixture = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { EditableImportPreview } from '/src/shared/components/EditableImportPreview';
import '/src/styles.css';
import '/src/modal-system.css';
function Screen() {
  const [data, setData] = useState({
    headers: ['Title', 'Identity', 'Priority', 'Status', 'Reference', 'Release', 'Sprint', 'Assignee', 'Notes'],
    rows: Array.from({ length: 57 }, (_, index) => ({ sourceRow: index + 2, cells: [
      'Example ' + (index + 2), 'id-' + index, '3', '', '', '', '', '', ...(index === 54 ? [] : ['note']), ...(index === 53 ? ['surplus'] : [])
    ] }))
  });
  const [editing, setEditing] = useState(false);
  const identity = data.headers.indexOf('Identity');
  return <div className="modal-backdrop"><div className="modal-card import-modal-card requirement-import-modal-card" role="dialog" aria-label="Import fixture">
    <div className="import-modal-body"><EditableImportPreview data={data} onChange={setData} onEditingChange={setEditing}
      columnRemovalWarnings={identity < 0 ? {} : { [identity]: 'Removing this column will clear the update identity.' }}/></div>
    <div className="import-modal-actions"><button type="button" disabled={editing} onClick={() => window.received = data}>Queue reviewed data</button></div>
  </div></div>;
}
createRoot(document.getElementById('root')).render(<Screen/>);
`;

test("bulk-import preview scrolls both ways, pins red delete controls, and edits distant rows and columns", { timeout: 90_000 }, async () => {
  const name = `editable-import-${randomUUID()}`;
  const html = new URL(`${name}.html`, root), tsx = new URL(`${name}.tsx`, root);
  let browser;
  try {
    await writeFile(tsx, fixture);
    await writeFile(html, `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="/${name}.tsx"></script>`);
    browser = await chromium.launch({ headless: true, ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}) });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${process.env.VITE_TEST_URL || "http://127.0.0.1:5197"}/${name}.html`);

    const dialog = page.getByRole("dialog", { name: "Import fixture" });
    await expect(dialog).toBeVisible();
    assert.ok(await dialog.evaluate(element => element.getBoundingClientRect().width > 1200));
    await page.setViewportSize({ width: 430, height: 850 });
    const viewport = page.getByRole("region", { name: "Scrollable import preview" });
    await expect.poll(() => viewport.evaluate(element => [element.scrollWidth > element.clientWidth, element.scrollHeight > element.clientHeight])).toEqual([true, true]);
    const queue = page.getByRole("button", { name: "Queue reviewed data", exact: true });
    await expect(page.getByRole("button", { name: /Next (rows|columns)/ })).toHaveCount(0);
    await expect(page.getByText(/Rows \d+–\d+ of \d+/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Remove row 55", exact: true })).toHaveCount(0);
    const firstDelete = page.getByRole("button", { name: "Remove row 2", exact: true });
    const position = () => firstDelete.evaluate(button => {
      const grid = button.closest('.editable-import__viewport');
      const icon = button.querySelector('svg');
      const [red, green, blue] = getComputedStyle(icon).stroke.match(/\d+/g).map(Number);
      return { distance: Math.round(grid.getBoundingClientRect().right - button.getBoundingClientRect().right), red: red > green && red > blue };
    });
    const initialDelete = await position();
    assert.ok(initialDelete.red && initialDelete.distance >= 0 && initialDelete.distance < 48);
    await viewport.evaluate(element => { element.scrollLeft = element.scrollWidth; });
    await expect.poll(async () => Math.abs((await position()).distance - initialDelete.distance)).toBeLessThan(3);
    assert.ok(await viewport.evaluate(element => element.scrollLeft > 0));
    await viewport.evaluate(element => { element.scrollTop = element.scrollHeight / 2; });
    await expect(firstDelete).toHaveCount(0);
    await viewport.evaluate(element => { element.scrollTop = 0; element.scrollLeft = 0; });
    const firstCell = page.getByRole("button", { name: "Edit Title, row 2", exact: true });
    await firstCell.click();
    const editor = page.getByRole("textbox", { name: "Title · Row 2", exact: true });
    await expect(editor).toBeFocused();
    await expect(queue).toBeDisabled();
    await editor.fill("Cancelled");
    await editor.press("Escape");
    await expect(firstCell).toBeFocused();
    await expect(firstCell).toHaveText("Example 2");

    await firstCell.click();
    const replacement = 'Updated, "quoted"\nNext line';
    await editor.fill(replacement);
    await page.getByRole("button", { name: "Save value", exact: true }).click();
    await expect(queue).toBeEnabled();

    await page.getByRole("button", { name: "Remove Identity column", exact: true }).click();
    await expect(queue).toBeDisabled();
    await expect(page.getByText("Removing this column will clear the update identity.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Keep column", exact: true }).click();
    await page.getByRole("button", { name: "Remove Identity column", exact: true }).click();
    await page.getByRole("button", { name: "Remove column", exact: true }).click();
    await expect(page.getByRole("columnheader", { name: /Identity/ })).toHaveCount(0);

    const removeRow = page.getByRole("button", { name: "Remove row 3", exact: true });
    await removeRow.click();
    await expect(removeRow).toHaveCount(0);
    await page.getByRole("button", { name: "Undo last change", exact: true }).click();
    await expect(removeRow).toBeVisible();
    await removeRow.click();

    await page.getByRole("spinbutton", { name: "Go to source row", exact: true }).fill("55");
    await page.getByRole("button", { name: "Go", exact: true }).click();
    await viewport.evaluate(element => { element.scrollLeft = element.scrollWidth; });
    await expect(page.getByRole("button", { name: "Edit Extra column 9, row 55", exact: true })).toHaveText("surplus");
    await page.getByRole("button", { name: /^Remove Extra column 9/ }).click();
    const missingCell = page.getByRole("button", { name: "Edit Notes, row 56", exact: true });
    await expect(missingCell).toHaveText("Missing");
    await missingCell.click();
    await page.getByRole("button", { name: "Save value", exact: true }).click();
    await expect(missingCell).toHaveText("Empty");
    await queue.click();

    const result = await page.evaluate(() => window.received);
    assert.equal(result.rows[0].cells[0], replacement);
    assert.equal(result.rows.length, 56);
    assert.equal(result.rows[1].sourceRow, 4);
    assert.deepEqual(result.headers, ["Title", "Priority", "Status", "Reference", "Release", "Sprint", "Assignee", "Notes"]);
    assert.equal(result.rows.find(row => row.sourceRow === 55).cells.length, result.headers.length);
    assert.equal(result.rows.find(row => row.sourceRow === 56).cells.at(-1), "");
    assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await Promise.all([rm(html, { force: true }), rm(tsx, { force: true })]);
  }
});
