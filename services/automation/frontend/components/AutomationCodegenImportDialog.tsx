import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { parseStepParameterName } from "@hellotest/platform/frontend/src/shared/lib/stepParameters";
import { HelloTestApiError } from "@hellotest/platform/frontend/src/lib/httpClient";
import { automationApi, type CodegenImportPreview } from "../api.client";
import { buildReadableAutomationInstructions, type AutomationReadableContext } from "../lib/automationReadableInstructions";
import { AutomationOverlay } from "./AutomationOverlay";
import "./AutomationCodegenImportDialog.css";

const maxSourceBytes = 64_000;

export function AutomationCodegenImportDialog({ caseId, repository, onClose, onImported }: {
  caseId: string;
  repository: AutomationReadableContext["repository"];
  onClose: () => void;
  onImported: (ids: string[]) => void;
}) {
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<CodegenImportPreview>();
  const [readingFile, setReadingFile] = useState(false);
  const [fileError, setFileError] = useState("");
  const sourceId = useId();
  const previewSource = useMutation({
    mutationFn: () => automationApi.previewCodegenImport(caseId, source),
    onSuccess: setPreview
  });
  const appendSections = useMutation({
    mutationFn: (key: string) => automationApi.importCodegen(caseId, source, key),
    onSuccess: result => onImported(result.ids)
  });
  const busy = readingFile || previewSource.isPending || appendSections.isPending;
  const sourceTooLarge = source.length > maxSourceBytes || new TextEncoder().encode(source).byteLength > maxSourceBytes;
  const previewKey = preview?.ready ? preview.preview_key : undefined;
  const failure = appendSections.error || previewSource.error;
  const stalePreview = appendSections.error instanceof HelloTestApiError && appendSections.error.code === "AUTOMATION_CODEGEN_PLAN_CHANGED";
  const instructions = preview?.sections.flatMap(section => {
    const rows = buildReadableAutomationInstructions(section.automation_code, { repository });
    return (rows.length ? rows.map(row => row.text) : [section.action, section.expected_result].filter(Boolean))
      .map((text, index) => ({ key: `${section.step_order}-${index}`, text }));
  }) || [];
  const edit = () => {
    setPreview(undefined);
    setFileError("");
    previewSource.reset();
    appendSections.reset();
  };
  const loadSource = async (file: File) => {
    edit();
    if (file.size > maxSourceBytes) {
      setFileError("Split recordings larger than 64 KB into shorter cases.");
      return;
    }
    setReadingFile(true);
    try {
      setSource(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
    } catch {
      setFileError("Choose a UTF-8 Playwright source file.");
    } finally {
      setReadingFile(false);
    }
  };

  return (
    <AutomationOverlay title="Import Playwright Codegen" variant="dialog" closeDisabled={busy} onClose={onClose}>
      <div className="automation-new-section-form automation-codegen-import">
        {previewKey && preview ? (
          <>
            <p>Review the instructions before adding them after the existing plan sections.</p>
            {preview.title ? <h3>{preview.title}</h3> : null}
            <ol className="automation-codegen-instructions" aria-label="Imported instructions">
              {instructions.map(({ key, text }) => <li key={key}>{text}</li>)}
            </ol>
            {preview.required_parameters.length ? (
              <p>This import uses scoped test data {preview.required_parameters.map(name => parseStepParameterName(name)?.token || name).join(", ")}.</p>
            ) : null}
            {preview.requires_base_url ? <p>Select a Test Environment with the application base URL before running these sections.</p> : null}
          </>
        ) : (
          <>
            <div className="form-field">
              <label htmlFor={sourceId}>Playwright Codegen source</label>
              <textarea id={sourceId} value={source} rows={10} disabled={busy} spellCheck={false}
                aria-invalid={sourceTooLarge || undefined} aria-describedby={sourceTooLarge ? `${sourceId}-limit` : undefined}
                onChange={event => { edit(); setSource(event.target.value); }} />
            </div>
            <label className="form-field">
              <span>Playwright Codegen file</span>
              <input type="file" accept=".ts,.js,.mts,.mjs,.cts,.cjs,.txt" disabled={busy} aria-invalid={Boolean(fileError) || undefined}
                aria-describedby={fileError ? `${sourceId}-file-error` : undefined} onChange={event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void loadSource(file);
              }} />
            </label>
            <p>Choose a file or paste one test from Playwright Codegen’s Playwright Test output.</p>
            {fileError ? <p className="inline-message error-message" id={`${sourceId}-file-error`} role="alert">{fileError}</p> : null}
            {sourceTooLarge ? <p className="inline-message error-message" id={`${sourceId}-limit`} role="alert">Split recordings larger than 64 KB into shorter cases.</p> : null}
            {preview?.diagnostics.length ? (
              <ul role="alert" aria-label="Import findings">
                {preview.diagnostics.map((diagnostic, index) => (
                  <li key={index}>Line {diagnostic.line} · {diagnostic.message}</li>
                ))}
              </ul>
            ) : null}
          </>
        )}
        {failure ? <p className="inline-message error-message" role="alert">{failure.message}</p> : null}
        <div className="automation-case-details-actions">
          <button type="button" className="ghost-button compact" disabled={busy} onClick={previewKey ? edit : onClose}>
            {previewKey ? "Edit Playwright source" : "Cancel"}
          </button>
          {previewKey ? (
            <button type="button" className="primary-button compact" disabled={busy} onClick={() => {
              if (stalePreview) {
                edit();
                previewSource.mutate();
              } else appendSections.mutate(previewKey);
            }}>
              {appendSections.isPending ? "Adding sections…" : stalePreview ? "Preview again" : "Add sections to plan"}
            </button>
          ) : (
            <button type="button" className="primary-button compact" disabled={busy || sourceTooLarge || Boolean(fileError) || !source.trim()}
              onClick={() => previewSource.mutate()}>
              {previewSource.isPending ? "Converting…" : "Preview instructions"}
            </button>
          )}
        </div>
      </div>
    </AutomationOverlay>
  );
}
