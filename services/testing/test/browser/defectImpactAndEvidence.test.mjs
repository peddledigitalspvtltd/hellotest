import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(new URL('../../../../testengine/backend/package.json', import.meta.url));
const { chromium } = require('playwright');
const root = new URL('../../../platform/frontend/', import.meta.url);
const fixture = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useDialogFocus } from '/src/shared/hooks/useDialogFocus';
import { ImpactCheckboxPicker } from '/services/testing/frontend/components/DefectImpactPicker';
import { defectEvidenceColumns } from '/services/testing/frontend/lib/defectEvidenceColumns';
import '/src/styles.css';
import '/services/testing/frontend/pages/IssuesPage.001-issue-detail.css';

function Picker({ label }) {
  const [selected, setSelected] = useState([]);
  return <ImpactCheckboxPicker label={label} items={[{ id: label, title: label + ' one' }]} selectedIds={selected}
    onChange={setSelected} emptyText="No records" placeholder="Search" />;
}
function Fixture() {
  const [active, setActive] = useState(true);
  const ref = useDialogFocus({ active, onClose: () => setActive(false) });
  return active && <div className="issue-detail-shell" role="dialog" aria-label="Report Defect" ref={ref}>
    <div className="issue-form-impact-grid">{['Suites', 'Modules', 'Cases', 'Stories'].map(label => <Picker key={label} label={label} />)}</div>
    <div aria-label="Evidence preview">{defectEvidenceColumns.map(column => <div key={column.key}>
      {column.render({ [column.key]: '<p>Checkout <strong>fails</strong> &amp; closes.</p>' })}</div>)}</div>
  </div>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
`;

test('impact pickers stay unobstructed and defect columns show readable evidence', { timeout: 90_000 }, async () => {
  const name = `defect-impact-evidence-${randomUUID()}`;
  const html = new URL(`${name}.html`, root), entry = new URL(`${name}.tsx`, root);
  let browser;
  try {
    await writeFile(entry, fixture);
    await writeFile(html, `<!doctype html><html><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    await page.goto(`${process.env.VITE_TEST_URL || 'http://127.0.0.1:5186'}/${name}.html`, { timeout: 45_000 });
    const dialog = page.getByRole('dialog', { name: 'Report Defect' });
    const modules = dialog.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Modules' }) });
    await dialog.locator('summary').filter({ hasText: 'Suites' }).click();
    await modules.locator('summary').click();
    await modules.getByRole('checkbox', { name: /Modules one/ }).check();
    for (const width of [1024, 390]) {
      await page.setViewportSize({ width, height: 768 });
      const overlapping = await dialog.locator('.issue-form-impact-grid').evaluate(grid => {
        const panels = [...grid.querySelectorAll('details[open] .impact-select-popover')].map(panel => panel.getBoundingClientRect());
        const controls = [...grid.querySelectorAll('summary')].map(summary => summary.getBoundingClientRect());
        return panels.some(panel => controls.some(control => panel.left < control.right && panel.right > control.left && panel.top < control.bottom && panel.bottom > control.top));
      });
      assert.equal(overlapping, false);
    }
    await modules.getByRole('checkbox').press('Escape');
    assert.equal(await modules.getAttribute('open'), null);
    assert.equal(await dialog.isVisible(), true);
    assert.match(await modules.locator('summary').innerText(), /1 selected/);
    const texts = await dialog.getByLabel('Evidence preview').locator('span').allTextContents();
    assert.equal(texts.length, 5);
    assert.ok(texts.every(text => text === 'Checkout fails & closes.'));
  } finally {
    await browser?.close();
    await Promise.allSettled([rm(html, { force: true }), rm(entry, { force: true })]);
  }
});
