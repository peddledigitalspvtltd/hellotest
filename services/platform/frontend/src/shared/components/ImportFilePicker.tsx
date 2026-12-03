import { useId, type ComponentPropsWithoutRef } from "react";
import "./ImportFilePicker.css";

type ImportFilePickerProps = Omit<ComponentPropsWithoutRef<"input">, "type" | "onChange" | "value" | "defaultValue"> & {
  fileNames: readonly string[];
  onFilesSelected: (files: File[]) => void;
};

export function ImportFilePicker({ fileNames, onFilesSelected, "aria-describedby": describedBy, ...inputProps }: ImportFilePickerProps) {
  const nameId = useId();
  const names = fileNames.join(", ");

  return <div className="import-file-picker">
    <label className="import-file-picker__trigger" data-disabled={inputProps.disabled || undefined}>
      <input {...inputProps} className="import-file-picker__input" type="file"
        aria-describedby={[describedBy, nameId].filter(Boolean).join(" ")}
        onChange={event => {
          const input = event.currentTarget;
          const files = Array.from(input.files || []);
          input.value = "";
          if (files.length) onFilesSelected(files);
        }}/>
      <span className="ghost-button compact" aria-hidden="true">{inputProps.multiple ? "Choose files" : "Choose file"}</span>
    </label>
    <span id={nameId} className="import-file-picker__name" title={names || undefined} aria-live="polite">{names || "No file chosen"}</span>
  </div>;
}
