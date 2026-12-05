import { useId, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { parseStepParameterName } from "@hellotest/platform/frontend/src/shared/lib/stepParameters";
import type { AutomationCaseType } from "@hellotest/platform/frontend/src/types";
import { automationApi, type CodegenImportPreview } from "../api.client";
import { buildReadableAutomationInstructions } from "../lib/automationReadableInstructions";
import "./AutomationCodegenImport.css";

const maxSourceBytes = 64_000;

export function AutomationCodegenImport({ appTypeId, caseType, onApply, onPendingChange }: {
  appTypeId: string;
  caseType: AutomationCaseType;
  onApply: (preview: CodegenImportPreview) => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<CodegenImportPreview>();
  const [readingFile, setReadingFile] = useState(false);
  const [fileError, setFileError] = useState("");
  const sourceId = useId();
  const panelRef = useRef<HTMLDetailsElement>(null);
  const previewSource = useMutation({
    mutationFn: () => automationApi.previewCodegenImport(appTypeId, caseType, source),
    onSuccess: setPreview
  });
  const busy = readingFile || previewSource.isPending;
  const sourceTooLarge = source.length > maxSourceBytes || new TextEncoder().encode(source).byteLength > maxSourceBytes;
  const readyPreview = preview?.ready ? preview : undefined;
  const instructions = readyPreview?.sections.flatMap(section => {
    const rows = buildReadableAutomationInstructions(section.automation_code);
    return (rows.length ? rows.map(row => row.text) : [section.action, section.expected_result].filter(Boolean))
      .map((text, index) => ({ key: `${section.step_order}-${index}`, text }));
  }) || [];
  const edit = () => {
    setPreview(undefined);
    setFileError("");
    previewSource.reset();
  };
  const finish = () => {
    edit();
    setSource("");
    onPendingChange(false);
    if (panelRef.current) {
      panelRef.current.open = false;
      panelRef.current.querySelector("summary")?.focus();
    }
  };
  const loadSource = async (file: File) => {
    edit();
    onPendingChange(true);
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
    <details className="automation-create-disclosure" ref={panelRef}>
      <summary>Import Playwright Codegen</summary>
      <div className="automation-create-disclosure-body automation-codegen-import">
        {readyPreview ? (
          <>
            <p>Review the instructions before adding them to the draft plan.</p>
            {readyPreview.title ? <h3>{readyPreview.title}</h3> : null}
            <ol className="automation-codegen-instructions" aria-label="Imported instructions">
              {instructions.map(({ key, text }) => <li key={key}>{text}</li>)}
            </ol>
            {readyPreview.required_parameters.length ? (
              <p>This import uses scoped test data {readyPreview.required_parameters.map(name => parseStepParameterName(name)?.token || name).join(", ")}.</p>
            ) : null}
            {readyPreview.requires_base_url ? <p>Select a Test Environment with the application base URL before running these sections.</p> : null}
          </>
        ) : (
          <>
            <div className="form-field">
              <label htmlFor={sourceId}>Playwright Codegen source</label>
              <textarea id={sourceId} value={source} rows={10} disabled={busy} spellCheck={false}
                aria-invalid={sourceTooLarge || undefined} aria-describedby={sourceTooLarge ? `${sourceId}-limit` : undefined}
                onChange={event => {
                  const value = event.target.value;
                  edit();
                  setSource(value);
                  onPendingChange(Boolean(value.trim()));
                }} />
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
        {previewSource.error ? <p className="inline-message error-message" role="alert">{previewSource.error.message}</p> : null}
        <div className="automation-case-details-actions">
          <button type="button" className="ghost-button compact" disabled={busy} onClick={finish}>Cancel import</button>
          {readyPreview ? (
            <>
              <button type="button" className="ghost-button compact" onClick={edit}>Edit Playwright source</button>
              <button type="button" className="primary-button compact" onClick={() => {
                onApply(readyPreview);
                finish();
              }}>Add sections to plan</button>
            </>
          ) : (
            <button type="button" className="primary-button compact" disabled={busy || sourceTooLarge || Boolean(fileError) || !source.trim()}
              onClick={() => previewSource.mutate()}>
              {previewSource.isPending ? "Converting…" : "Preview instructions"}
            </button>
          )}
        </div>
      </div>
    </details>
  );
}
