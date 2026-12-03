import { useMutation } from "@tanstack/react-query";
import { IconDownload } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { DialogCloseButton } from "@hellotest/platform/frontend/src/shared/components/DialogCloseButton";
import { EditableImportPreview, type ImportPreviewData } from "@hellotest/platform/frontend/src/shared/components/EditableImportPreview";
import { FormField } from "@hellotest/platform/frontend/src/shared/components/FormField";
import { InfoTooltip } from "@hellotest/platform/frontend/src/shared/components/InfoTooltip";
import { ImportFilePicker } from "@hellotest/platform/frontend/src/shared/components/ImportFilePicker";
import { useDialogFocus } from "@hellotest/platform/frontend/src/shared/hooks/useDialogFocus";
import { downloadCsvRecords } from "@hellotest/platform/frontend/src/shared/lib/csvExport";
import type { RequirementIteration, RequirementRelease } from "@hellotest/platform/frontend/src/types";
import {
  createStoryImportTemplate, readRequirementImportPreview, resolveImportedRequirementPlanning,
  storyImportColumnKey, validateRequirementImportPreview, validateStoryImportMetadata,
  type ImportedRequirementRow
} from "../lib/requirementImport";
import "./StoryBulkImportDialog.css";

type Validation = { errors: string[]; warnings: string[] };
const emptyValidation: Validation = { errors: [], warnings: [] };

export function StoryBulkImportDialog({ projectId, metadata, loadingMetadata, metadataError, iterations, releases,
  canImport, canUpdate, canUpdatePlanning, canEditCaseLinks, canEditBugLinks, submit, onQueued, onClose }: {
  projectId: string;
  metadata?: Parameters<typeof createStoryImportTemplate>[0];
  loadingMetadata: boolean;
  metadataError: boolean;
  iterations: RequirementIteration[];
  releases: RequirementRelease[];
  canImport: boolean;
  canUpdate: boolean;
  canUpdatePlanning: boolean;
  canEditCaseLinks: boolean;
  canEditBugLinks: boolean;
  submit: (input: { project_id: string; rows: ImportedRequirementRow[]; row_numbers: number[] }) => Promise<{ transaction_id: string }>;
  onQueued: (transactionId: string) => void;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<ImportPreviewData | null>(null);
  const [fileName, setFileName] = useState("");
  const [readVersion, setReadVersion] = useState(0);
  const [validation, setValidation] = useState<Validation>(emptyValidation);
  const [submissionError, setSubmissionError] = useState("");
  const [changed, setChanged] = useState(false);
  const [editing, setEditing] = useState(false);
  const [reading, setReading] = useState(false);
  const generation = useRef(0);
  const queueing = useRef(false);
  const mounted = useRef(false);
  const errorSummaryRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current++; };
  }, []);
  useEffect(() => {
    if (validation.errors.length || submissionError) errorSummaryRef.current?.focus();
  }, [validation.errors, submissionError]);

  const importer = useMutation({ mutationFn: submit });
  const busy = importer.isPending || editing;
  const dialogRef = useDialogFocus<HTMLDivElement>({ closeDisabled: busy, onClose });
  const scopeReady = Boolean(projectId && metadata && !loadingMetadata && !metadataError);
  const hasRows = Boolean(preview?.rows.length);

  const clearPreview = () => {
    generation.current++;
    setPreview(null);
    setFileName("");
    setValidation(emptyValidation);
    setSubmissionError("");
    setChanged(false);
    setReading(false);
  };

  const readFile = async (file: File) => {
    clearPreview();
    const version = generation.current;
    setFileName(file.name);
    setReading(true);
    try {
      if (file.size > 48 * 1024 * 1024) throw new Error("The CSV exceeds 48 MB. Split it into smaller imports.");
      const text = await file.text();
      if (generation.current !== version) return;
      const data = readRequirementImportPreview(text);
      const { errors, warnings } = validateRequirementImportPreview(data);
      setPreview(data);
      setReadVersion(version);
      setValidation({ errors, warnings });
    } catch (error) {
      if (generation.current === version) setValidation({ errors: [error instanceof Error ? error.message : "Unable to parse CSV."], warnings: [] });
    } finally {
      if (generation.current === version) setReading(false);
    }
  };

  const updatePreview = (data: ImportPreviewData) => {
    setPreview(data);
    setValidation(emptyValidation);
    setSubmissionError("");
    setChanged(true);
  };

  const validate = () => {
    if (!preview || !metadata || !scopeReady) return null;
    const { rows, rowNumbers, errors, warnings } = validateRequirementImportPreview(preview);
    setChanged(false);
    if (errors.length) {
      setValidation({ errors, warnings });
      return null;
    }
    try {
      const checked = resolveImportedRequirementPlanning(validateStoryImportMetadata(rows, metadata, rowNumbers), iterations, releases, rowNumbers);
      if (checked.some(row => row.iteration_id || row.release_id) && !canUpdatePlanning) throw new Error("Sprint and Release update permission is required to import these assignments.");
      if (checked.some(row => row.story_id) && !canUpdate) throw new Error("Story update permission is required for rows with a Story ID.");
      if (checked.some(row => row.linked_test_cases !== undefined) && !canEditCaseLinks) throw new Error("Test Case update permission is required to import test links.");
      if (checked.some(row => row.linked_bugs !== undefined) && !canEditBugLinks) throw new Error("Defect management permission is required to import Defect links.");
      setValidation({ errors, warnings });
      return { rows: checked, row_numbers: rowNumbers };
    } catch (error) {
      setValidation({ errors: [error instanceof Error ? error.message : "Unable to validate the Story import."], warnings });
      return null;
    }
  };

  const queue = async () => {
    if (queueing.current || busy || !scopeReady || !canImport || reading) return;
    setSubmissionError("");
    const checked = validate();
    if (!checked?.rows.length) return;
    queueing.current = true;
    try {
      const receipt = await importer.mutateAsync({ project_id: projectId, ...checked });
      if (mounted.current) onQueued(receipt.transaction_id);
    } catch (error) {
      if (mounted.current) setSubmissionError(error instanceof Error ? error.message : "Unable to import Stories.");
    } finally {
      queueing.current = false;
    }
  };

  const storyIdColumn = preview?.headers.findIndex(header => storyImportColumnKey(header) === "story_id") ?? -1;
  const hasUpdateIds = storyIdColumn >= 0 && preview?.rows.some(row => row.cells[storyIdColumn]?.trim());
  const columnRemovalWarnings = hasUpdateIds ? {
    [storyIdColumn]: "Rows with Story IDs will use the create import rules. Existing title and reference matches will be skipped."
  } : undefined;
  const canQueue = canImport && scopeReady && hasRows && !validation.errors.length && !reading && !busy;

  return <div className="modal-backdrop" onClick={() => !busy && onClose()} role="presentation">
    <div className="modal-card import-modal-card requirement-import-modal-card" aria-labelledby="bulk-requirement-import-title"
      aria-modal="true" onClick={event => event.stopPropagation()} ref={dialogRef} role="dialog" tabIndex={-1}>
      <div className="import-modal-header">
        <div className="import-modal-title"><div className="modal-title-info-row">
          <h2 className="dialog-title" id="bulk-requirement-import-title">Bulk import Stories</h2>
          <InfoTooltip label="Story CSV import guidance" title="Story CSV import guidance" content={<>
            <p>Use the current Story fields and native Sprint/Release IDs in the template. Status options: {(metadata?.workflow_statuses?.statuses || []).map(status => status.value).join(", ") || "Loading…"}. Priority: 1 (Critical) through 5 (Lowest). Lists and custom fields accept JSON, preserving commas and multiline text.</p>
            <p>Leave Story ID empty to create. Existing title or reference matches are skipped. To update, export the Story and retain its Story ID and Expected Revision. Empty cells preserve saved values. Use [] to clear a list.</p>
          </>}/>
        </div></div>
        <div className="requirement-import-header-actions">
          <button className="ghost-button compact template-download-action" type="button" disabled={!scopeReady} onClick={() => {
            if (metadata) downloadCsvRecords("hellotest-story-import-template.csv", [createStoryImportTemplate(metadata, iterations, releases)]);
          }}><IconDownload aria-hidden="true" size={16}/><span>Download Story Template</span></button>
          <DialogCloseButton disabled={busy} label="Close Story import" onClick={onClose}/>
        </div>
      </div>
      <div className="import-modal-body">
        <FormField label="CSV File" hint="Title is required.">
          <ImportFilePicker accept=".csv,text/csv" disabled={busy} fileNames={fileName ? [fileName] : []}
            onFilesSelected={files => void readFile(files[0])}/>
        </FormField>
        {reading ? <p className="muted" role="status">Reading CSV…</p> : null}
        {preview && changed ? <p className="muted" role="status">Preview changed. Validate changes or queue when you’re ready.</p> : null}
        {metadataError ? <p className="muted" role="status">Story field or planning metadata could not be loaded. Refresh before importing.</p> : null}
        {validation.errors.length || submissionError ? <div className="empty-state compact error-message" role="alert" tabIndex={-1} ref={errorSummaryRef}>
          {submissionError ? <div>{submissionError}</div> : null}
          {validation.errors.slice(0, 10).map((error, index) => <div key={index}>{error}</div>)}
          {validation.errors.length > 10 ? <div>And {validation.errors.length - 10} more issues. Correct the preview and validate again.</div> : null}
        </div> : null}
        {validation.warnings.length ? <div className="empty-state compact">
          {validation.warnings.slice(0, 6).map(warning => <div key={warning}>{warning}</div>)}
        </div> : null}
        {preview ? <EditableImportPreview key={readVersion} data={preview} onChange={updatePreview}
          onEditingChange={setEditing} disabled={reading || importer.isPending} columnRemovalWarnings={columnRemovalWarnings}/> : null}
      </div>
      <div className="action-row import-modal-actions">
        <button className="ghost-button" disabled={!fileName || busy} onClick={clearPreview} type="button">Clear preview</button>
        {preview ? <button className="ghost-button" type="button" disabled={busy || reading || !scopeReady || !hasRows} onClick={() => { setSubmissionError(""); validate(); }}>Validate changes</button> : null}
        {canImport ? <button className="primary-button requirement-import-submit-button" disabled={!canQueue} onClick={() => void queue()} type="button">
          {importer.isPending ? "Queuing…" : "Queue Stories"}
        </button> : null}
      </div>
    </div>
  </div>;
}
