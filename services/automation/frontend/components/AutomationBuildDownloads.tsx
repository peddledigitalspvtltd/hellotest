import { useEffect, useRef, useState } from "react";
import { requestBlob } from "@hellotest/platform/frontend/src/lib/httpClient";

export type AutomationBuildScript = { test_case_id: string; title?: string; artifact_id: string };

export function AutomationBuildDownloads({ activityId, scripts }: { activityId: string; scripts: AutomationBuildScript[] }) {
  const pending = useRef<AbortController | null>(null);
  const [downloading, setDownloading] = useState("");
  const [error, setError] = useState("");
  useEffect(() => () => pending.current?.abort(), []);

  const download = async ({ title, artifact_id: artifactId }: AutomationBuildScript) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setDownloading(artifactId);
    setError("");
    try {
      const path = `/workspace-transactions/${encodeURIComponent(activityId)}/artifacts/${encodeURIComponent(artifactId)}/download`;
      const blob = await requestBlob(path, { signal: controller.signal, cache: "no-store" });
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const filename = title?.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "automation";
      anchor.href = url;
      anchor.download = `${filename}.spec.ts`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch {
      if (!controller.signal.aborted) setError("The script could not be downloaded. Check your access and retry.");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setDownloading("");
    }
  };

  return <div className="automation-build-downloads" role="group" aria-label="Generated scripts">
    {scripts.map(script => <button key={script.test_case_id} type="button" className="ghost-button compact" disabled={Boolean(downloading)}
      onClick={() => void download(script)}>{downloading === script.artifact_id ? "Downloading…" : scripts.length === 1 ? "Download script" : `Download ${script.title || "automation script"}`}</button>)}
    {error ? <p role="alert">{error}</p> : null}
  </div>;
}
