import { richTextToPlainText } from "@hellotest/platform/frontend/src/platform/components/RichTextEditor";
import type { DataTableColumn } from "@hellotest/platform/frontend/src/shared/components/DataTable";
import type { Issue } from "@hellotest/platform/frontend/src/types";

export const defectEvidenceColumns = ([
  ["steps_to_reproduce", "Steps To Reproduce"],
  ["expected_result", "Expected Result"],
  ["actual_result", "Actual Result"],
  ["root_cause", "Primary Root Cause"],
  ["qa_root_cause", "QA Root Cause"]
] as const).map(([key, label]): DataTableColumn<Issue> => ({
  key, label, defaultVisible: false, width: 300, minWidth: 180,
  sortValue: item => richTextToPlainText(item[key]),
  render: item => {
    const text = richTextToPlainText(item[key]);
    return <span className="data-table-description-clamp" title={text || undefined}>{text || "—"}</span>;
  }
}));
