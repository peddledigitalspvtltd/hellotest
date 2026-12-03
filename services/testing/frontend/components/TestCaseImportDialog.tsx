import { useEffect, useId, useRef, useState } from "react";
import { IconDownload } from "@tabler/icons-react";
import { DialogCloseButton } from "@hellotest/platform/frontend/src/shared/components/DialogCloseButton";
import { EditableImportPreview } from "@hellotest/platform/frontend/src/shared/components/EditableImportPreview";
import { FormField } from "@hellotest/platform/frontend/src/shared/components/FormField";
import { InfoTooltip } from "@hellotest/platform/frontend/src/shared/components/InfoTooltip";
import { ImportFilePicker } from "@hellotest/platform/frontend/src/shared/components/ImportFilePicker";
import { useDialogFocus } from "@hellotest/platform/frontend/src/shared/hooks/useDialogFocus";
import { downloadCsvRecords } from "@hellotest/platform/frontend/src/shared/lib/csvExport";
import { testingApi } from "../api.client";
import { buildTestCaseImportTemplate, stageNormalizedTestCases, testCaseImportColumnWarnings, validateTestCaseImportPreview, type ImportedTestCaseRow } from "../lib/testCaseImport";
import { prepareTestCaseImportBatch, TEST_CASE_IMPORT_SOURCE_OPTIONS, type PreparedTestCaseImportBatch, type TestCaseImportSource, type TestCaseImportSourceSelection } from "../lib/testCaseSourceImport";
import { importedRowHasProtectedAutomation } from "../workspaces/test-cases/testCaseWorkspaceUtils";
import "../pages/TestCasesPage.import.css";

type QueueResult = Awaited<ReturnType<typeof testingApi.testCases.bulkImport>>;
type QueueError = Error & {
  import_validation_errors?: Array<{ file_name: string; row: number; message: string }>;
  remaining_payloads?: Array<{ batches?: Array<{
    file_name?: string; import_source: TestCaseImportSource; row_offset?: number; row_numbers?: number[]; rows: ImportedTestCaseRow[];
  }> }>;
};

export function TestCaseImportDialog({ appTypeId, requirements, canImport, canEditAutomationCode, onClose, onQueued }: {
  appTypeId: string;
  requirements: Array<{ id: string; title: string }>;
  canImport: boolean;
  canEditAutomationCode: boolean;
  onClose: () => void;
  onQueued: (response: QueueResult) => void;
}) {
  const titleId = useId();
  const [source, setSource] = useState<TestCaseImportSourceSelection>("auto");
  const [requirement, setRequirement] = useState("");
  const [batches, setBatches] = useState<PreparedTestCaseImportBatch[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState("");
  const [selectedFileNames, setSelectedFileNames] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [operation, setOperation] = useState<"validating" | "queuing" | null>(null);
  const [validationPassed, setValidationPassed] = useState(false);
  const [fileWarnings, setFileWarnings] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [validation, setValidation] = useState<string[]>([]);
  const validationRef = useRef<HTMLDivElement>(null);
  const activeOperation = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (error) validationRef.current?.focus();
  }, [error, validation]);
  const busy = preparing || operation !== null;
  const locked = busy || editing;
  const dialogRef = useDialogFocus<HTMLDivElement>({ closeDisabled: locked, onClose });
  const activeBatch = batches.find(batch => batch.id === selectedBatchId) ?? batches[0];
  const hasRows = batches.some(batch => batch.preview.rows.length > 0);
  const canSubmit = canImport && !!appTypeId && hasRows && !locked;
  const fileNames = activeBatch && !preparing ? [activeBatch.fileName] : selectedFileNames;
  const warnings = [...fileWarnings, ...batches.flatMap(batch => batch.warnings.map(warning => `${batch.fileName} · ${warning}`))];

  function clearValidation() {
    setError("");
    setValidation([]);
    setValidationPassed(false);
  }

  async function loadFiles(files: File[]) {
    if (!files.length || editing || activeOperation.current) return;
    setSelectedFileNames(files.map(file => file.name));
    setPreparing(true);
    activeOperation.current = true;
    clearValidation();
    try {
      const prepared: PreparedTestCaseImportBatch[] = [];
      const failures: string[] = [];
      for (const file of files) {
        if (!mounted.current) return;
        try {
          prepared.push(await prepareTestCaseImportBatch(file, source));
        } catch (cause) {
          failures.push(`${file.name} · ${cause instanceof Error ? cause.message : "Unable to parse file."}`);
        }
      }
      if (!mounted.current) return;
      setBatches(current => [...current, ...prepared]);
      if (prepared.length) setSelectedBatchId(prepared[0].id);
      setFileWarnings(current => [...current, ...failures]);
    } finally {
      activeOperation.current = false;
      if (mounted.current) setPreparing(false);
    }
  }

  async function review(nextOperation: "validating" | "queuing") {
    if (!canSubmit || activeOperation.current) return;
    activeOperation.current = true;
    clearValidation();
    setOperation(nextOperation);
    try {
      const problems: string[] = [];
      let invalidRows = 0;
      let invalidFiles = 0;
      const inputs = batches.filter(batch => batch.preview.rows.length).map(batch => {
        try {
          const parsed = validateTestCaseImportPreview(batch.preview, batch.normalized);
          invalidRows += parsed.failed;
          problems.push(...parsed.errors.slice(0, Math.max(0, 100 - problems.length)).map(problem => `${batch.fileName} · row ${problem.row} · ${problem.message}`));
          return { file_name: batch.fileName, import_source: batch.source, rows: parsed.rows, row_numbers: batch.preview.rows.map(row => row.sourceRow) };
        } catch (cause) {
          invalidFiles += 1;
          if (problems.length < 100) problems.push(`${batch.fileName} · ${cause instanceof Error ? cause.message : "Invalid columns."}`);
          return null;
        }
      }).filter(input => input !== null);
      if (invalidRows || invalidFiles) {
        setValidation(problems);
        setError("Correct or remove the listed rows or columns before queuing.");
        return;
      }
      if (!canEditAutomationCode && inputs.some(batch => batch.rows.some(importedRowHasProtectedAutomation))) {
        setError("Automation build and code access are required to import automation code or API request definitions. Remove those values, columns, or rows before queuing.");
        return;
      }
      const input = { app_type_id: appTypeId, requirement_id: requirement || undefined, batches: inputs };
      if (nextOperation === "validating") {
        await testingApi.testCases.validateBulkImport(input);
        if (mounted.current) setValidationPassed(true);
      } else {
        const response = await testingApi.testCases.bulkImport(input);
        if (mounted.current) onQueued(response);
      }
    } catch (cause) {
      if (!mounted.current) return;
      const failure = cause instanceof Error ? cause as QueueError : undefined;
      setError(failure?.message || (nextOperation === "validating" ? "Unable to validate test cases." : "Unable to import test cases."));
      setValidation((failure?.import_validation_errors || []).map(item => `${item.file_name} · row ${item.row} · ${item.message}`));
      const remaining = failure?.remaining_payloads?.flatMap(payload => payload.batches || []);
      if (nextOperation === "queuing" && remaining?.length) {
        const restored = remaining.map((batch, index): PreparedTestCaseImportBatch => ({
          id: `remaining-${Date.now()}-${index}`, fileName: batch.file_name || "Import", source: batch.import_source,
          normalized: true, preview: stageNormalizedTestCases(batch.rows, batch.row_numbers ?? batch.rows.map((_, row) => (batch.row_offset || 0) + row + 1)),
          warnings: ["Only unqueued rows remain here. Previously accepted batches are tracked in TestOps."]
        }));
        setBatches(restored);
        setSelectedBatchId(restored[0].id);
      }
    } finally {
      activeOperation.current = false;
      if (mounted.current) setOperation(null);
    }
  }

  return <div className="modal-backdrop" onClick={() => { if (!locked) onClose(); }}>
    <div aria-labelledby={titleId} aria-modal="true" className="modal-card import-modal-card test-case-import-modal-card"
      onClick={event => event.stopPropagation()} ref={dialogRef} role="dialog" tabIndex={-1}>
      <div className="import-modal-header">
        <div className="import-modal-title"><div className="modal-title-info-row">
          <h2 className="dialog-title" id={titleId}>Import test cases from external sources</h2>
          <InfoTooltip content={<>
            <p>Import CSV, JUnit XML, TestNG XML, or Postman collections. Large files are queued in batches. Track progress and download row outcomes in TestOps → Batch Process.</p>
            <p>Use JSON for structured fields such as Steps and Parameter Values. Link Stories, Suites, Modules and datasets by existing IDs or names.</p>
          </>} label="Test case import information" />
        </div></div>
        <button className="ghost-button compact template-download-action" type="button" onClick={() => downloadCsvRecords("hellotest-test-case-import-template.csv", buildTestCaseImportTemplate())}><IconDownload aria-hidden="true" size={16} /><span>Download Template</span></button>
        <DialogCloseButton disabled={locked} label="Close bulk import" onClick={onClose}/>
      </div>
      <div className="import-modal-body">
        <div className={`record-grid${batches.length > 1 ? " test-case-import-controls--multiple" : ""}`}>
          <FormField label="Source type"><select value={source} disabled={locked} onChange={event => setSource(event.target.value as TestCaseImportSourceSelection)}>
            {TEST_CASE_IMPORT_SOURCE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select></FormField>
          <FormField label="Import file"><ImportFilePicker accept=".csv,.xml,.json,text/csv,text/xml,application/xml,application/json"
            multiple disabled={locked} fileNames={fileNames} onFilesSelected={files => void loadFiles(files)}/></FormField>
          <FormField label="Default story"><select value={requirement} disabled={locked} onChange={event => { setRequirement(event.target.value); clearValidation(); }}>
            <option value="">No story</option>
            {requirements.map(story => <option key={story.id} value={story.id}>{story.title}</option>)}
          </select></FormField>
          {activeBatch && batches.length > 1 ? <FormField label="File to review">
            <select value={activeBatch.id} disabled={locked} onChange={event => setSelectedBatchId(event.target.value)}>
              {batches.map(batch => <option key={batch.id} value={batch.id}>{batch.fileName}</option>)}
            </select>
          </FormField> : null}
        </div>
        {preparing ? <p role="status">Preparing import preview…</p> : null}
        {warnings.length ? <ul className="empty-state compact" aria-label="Import notes">{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul> : null}
        {error ? <div className="empty-state compact" ref={validationRef} role="alert" tabIndex={-1}><strong>{error}</strong>
          {validation.length ? <ul>{validation.map((message, index) => <li key={index}>{message}</li>)}</ul> : null}
        </div> : null}
        {activeBatch ? <EditableImportPreview key={activeBatch.id} data={activeBatch.preview} disabled={busy}
          columnRemovalWarnings={testCaseImportColumnWarnings(activeBatch.preview.headers)} onEditingChange={setEditing}
          onChange={preview => {
            setBatches(current => current.map(batch => batch.id === activeBatch.id ? { ...batch, preview } : batch));
            clearValidation();
          }}/>
        : null}
      </div>
      <div className="action-row import-modal-actions">
        {validationPassed ? <span className="muted" role="status">Validation passed. Test cases are ready to queue.</span> : null}
        <button className="ghost-button" disabled={locked || (!batches.length && !fileWarnings.length)} onClick={() => {
          setBatches([]); setSelectedBatchId(""); setSelectedFileNames([]); setFileWarnings([]); setSource("auto"); clearValidation();
        }} type="button">Clear</button>
        {canImport ? <>
          <button className="ghost-button" disabled={!canSubmit} type="button" onClick={() => void review("validating")}>
            {operation === "validating" ? "Validating…" : "Validate changes"}
          </button>
          <button className="primary-button" disabled={!canSubmit} onClick={() => void review("queuing")} type="button">
            {operation === "queuing" ? "Validating and queuing…" : "Queue Test Cases"}
          </button>
        </> : null}
      </div>
    </div>
  </div>;
}
