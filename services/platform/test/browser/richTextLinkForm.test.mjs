import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(new URL("../../../../testengine/backend/package.json", import.meta.url));
const { chromium } = require("playwright");
const root = new URL("../../frontend/", import.meta.url);
const fixture = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '/src/auth/AuthContext';
import { sessionStorage } from '/src/lib/api';
import { RichTextEditor } from '/src/platform/components/RichTextEditor';
import '/src/styles.css';
import '/src/modal-system.css';

sessionStorage.clear();
window.sprintSubmits = [];
function SprintForm({ mode }) {
  const [goal, setGoal] = useState(mode === 'Edit' ? '<p>Existing Sprint goal</p>' : '');
  return <form aria-label={mode + ' Sprint'} onSubmit={(event) => {
    event.preventDefault();
    window.sprintSubmits.push({ mode, goal });
  }}>
    <RichTextEditor aria-label={mode + ' Sprint goal'} toolbarPreset="sprint-goal" value={goal} onChange={setGoal} />
    <button type="submit">{mode} Sprint</button>
  </form>;
}
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient()}>
    <AuthProvider><SprintForm mode="Create" /><SprintForm mode="Edit" /></AuthProvider>
  </QueryClientProvider>
);
`;

test("adding a Sprint Goal link stays in the editor until the Sprint form is submitted", { timeout: 60_000 }, async () => {
  const name = "sprint-link-form-" + randomUUID();
  const html = new URL(name + ".html", root);
  const entry = new URL(name + ".tsx", root);
  let browser;
  try {
    await writeFile(entry, fixture);
    await writeFile(html, `<!doctype html><html><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(`${process.env.VITE_TEST_URL || "http://127.0.0.1:5198"}/${name}.html`);

    for (const mode of ["Create", "Edit"]) {
      const form = page.getByRole("form", { name: mode + " Sprint", exact: true });
      assert.equal(await form.getByRole("button", { name: "Image", exact: true }).count(), 0);
      await form.getByRole("button", { name: "Link", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Add link", exact: true });
      await dialog.getByLabel("Text to display").fill(mode + " project reference");
      const url = dialog.getByLabel("Link URL");
      await url.fill("https://example.test/reference");
      if (mode === "Create") await dialog.getByRole("button", { name: "Add link", exact: true }).click();
      else await url.press("Enter");
      await form.getByRole("link", { name: mode + " project reference", exact: true }).waitFor();
    }
    assert.deepEqual(await page.evaluate(() => window.sprintSubmits), []);
    await page.getByRole("button", { name: "Edit Sprint", exact: true }).click();
    const [submitted] = await page.evaluate(() => window.sprintSubmits);
    assert.equal(submitted.mode, "Edit");
    assert.match(submitted.goal, /href="https:\/\/example\.test\/reference"/);
  } finally {
    await browser?.close();
    await Promise.allSettled([rm(html, { force: true }), rm(entry, { force: true })]);
  }
});
