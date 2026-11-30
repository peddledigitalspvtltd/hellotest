import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../../frontend/lib/deliveryStatus.ts', import.meta.url), 'utf8');
const exportsObject = {};
new Function('exports', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(exportsObject);

test('Story status labels preserve QA and respect the active status catalog', () => {
  assert.equal(exportsObject.formatStoryStatus('qa_in_progress'), 'QA In Progress');
  assert.equal(exportsObject.formatStoryStatus('QA-blocked', [{ value: 'qa_blocked', label: 'QA Blocked' }]), 'QA Blocked');
  assert.equal(exportsObject.formatStoryStatus('qa_ready', [{ value: 'qa_ready', label: 'Ready for QA' }]), 'Ready for QA');
});
