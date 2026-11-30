import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ActivityIcon, OpenIcon, SearchIcon } from "@hellotest/platform/frontend/src/platform/components/AppIcons";
import { CatalogActionMenu } from "@hellotest/platform/frontend/src/shared/components/CatalogActionMenu";
import { DataTable, type DataTableColumn } from "@hellotest/platform/frontend/src/shared/components/DataTable";
import { DisplayIdBadge } from "@hellotest/platform/frontend/src/shared/components/DisplayIdBadge";
import { LoadingState } from "@hellotest/platform/frontend/src/shared/components/LoadingState";
import { StatusBadge } from "@hellotest/platform/frontend/src/shared/components/StatusBadge";
import { testingApi } from "@hellotest/testing/frontend/api.client";
import { executionCaseInstanceKey } from "@hellotest/testing/frontend/lib/executionCaseLifecycle";
import { useCapabilityAccess } from "@hellotest/platform/frontend/src/platform/hooks/useCapabilityAccess";
import { optionalQueryView } from "@hellotest/platform/frontend/src/shared/lib/optionalQueryView";
import { asArray } from "@hellotest/platform/frontend/src/shared/lib/collectionGuards";
import type { TraceabilityRunHistoryItem } from "@hellotest/platform/frontend/src/types";

const formatTimestamp = (value?: string | null) => {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
};

const durationMsFor = (item: TraceabilityRunHistoryItem) => {
  if (item.derived) return null;
  if (item.duration_ms != null && Number.isFinite(Number(item.duration_ms)) && Number(item.duration_ms) >= 0) return Number(item.duration_ms);
  if (!item.result_started_at || !item.result_ended_at) return null;
  const durationMs = new Date(item.result_ended_at).getTime() - new Date(item.result_started_at).getTime();
  return Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : null;
};

const formatDurationMs = (value: number | null) => {
  if (value === null) return "—";
  const totalSeconds = Math.round(value / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes ? `${minutes}m ${seconds}s` : `${seconds}s`;
};

export function TraceabilityRunHistory({
  appTypeId,
  projectId,
  requirementId,
  testCaseId,
  compact = false
}: {
  appTypeId?: string;
  projectId: string;
  requirementId?: string;
  testCaseId?: string;
  compact?: boolean;
}) {
  const navigate = useNavigate();
  const { can } = useCapabilityAccess(projectId);
  const canView = can("run.view") && can("result.view");
  const historyQuery = optionalQueryView(useQuery({
    queryKey: ["traceability-run-history", projectId, appTypeId || "all", requirementId || "", testCaseId || ""],
    queryFn: () => testingApi.executions.history({
      project_id: projectId,
      app_type_id: appTypeId || undefined,
      requirement_id: requirementId || undefined,
      test_case_id: testCaseId || undefined,
      page_size: 25
    }),
    enabled: canView && Boolean(projectId && (requirementId || testCaseId)),
    staleTime: 30_000
  }), canView);
  const rows = asArray(historyQuery.data);
  const [searchTerm, setSearchTerm] = useState("");
  const [resultFilter, setResultFilter] = useState("all");
  const filteredRows = useMemo(() => {
    const normalizedSearch = searchTerm.trim().toLowerCase();

    return rows.filter((row) => {
      if (resultFilter !== "all" && row.result_status !== resultFilter) return false;
      if (!normalizedSearch) return true;
      return [
        row.execution_id,
        row.execution_display_id || "",
        row.execution_name,
        row.execution_status || "",
        row.test_case_id,
        row.test_case_title,
        row.source_display_id || "",
        row.result_status,
        row.release || "",
        ...row.defects
      ].join(" ").toLowerCase().includes(normalizedSearch);
    });
  }, [resultFilter, rows, searchTerm]);
  const resultOptions = useMemo(
    () => Array.from(new Set(rows.map((row) => row.result_status).filter(Boolean))).sort((left, right) => left.localeCompare(right)),
    [rows]
  );
  const runHealth = useMemo(() => {
    const comparableStatuses = ["passed", "failed", "blocked", "error"];
    const finalized = rows.filter((row) => comparableStatuses.includes(String(row.result_status || "").toLowerCase()));
    const recent = rows.slice(0, 16).reverse();
    const latestFirst = finalized.slice(0, 16);
    const latestStatus = String(latestFirst[0]?.result_status || "").toLowerCase();
    const streak = latestFirst.findIndex((row) => String(row.result_status || "").toLowerCase() !== latestStatus);
    const rateFor = (items: TraceabilityRunHistoryItem[]) => {
      const comparable = items.filter((row) => comparableStatuses.includes(String(row.result_status || "").toLowerCase()));
      return comparable.length ? Math.round((comparable.filter((row) => String(row.result_status || "").toLowerCase() === "passed").length / comparable.length) * 100) : null;
    };
    const currentWindow = finalized.slice(0, 5);
    const previousWindow = finalized.slice(5, 10);
    const recentRate = rateFor(currentWindow);
    const previousRate = rateFor(previousWindow);
    const rateDelta = recentRate === null || previousRate === null ? null : recentRate - previousRate;
    const direction = rateDelta === null || Math.abs(rateDelta) < 5
      ? "stable"
      : rateDelta > 0 ? "improving" : "declining";
    const durations = currentWindow.map(durationMsFor).filter((value): value is number => value !== null).sort((left, right) => left - right);
    const medianDurationMs = durations.length
      ? durations.length % 2
        ? durations[Math.floor(durations.length / 2)]
        : (durations[(durations.length / 2) - 1] + durations[durations.length / 2]) / 2
      : null;
    const defectCount = new Set(currentWindow.flatMap((row) => row.defects)).size;
    const health = recentRate === null
      ? { label: "No signal", tone: "neutral" }
      : latestStatus === "passed" && recentRate >= 80
        ? { label: "Healthy", tone: "success" }
        : recentRate >= 60
          ? { label: "Watch", tone: "warning" }
          : { label: "At risk", tone: "danger" };
    return {
      finalized: finalized.length,
      recent,
      recentRate,
      previousRate,
      rateDelta,
      latestStatus,
      streak: streak === -1 ? latestFirst.length : streak,
      direction,
      medianDurationMs,
      defectCount,
      health
    };
  }, [rows]);

  const openRun = (item: TraceabilityRunHistoryItem) => {
    const view = item.trigger === "local" ? "local-runs" : "suite-runs";
    const testCase = item.source_test_case_id || item.test_case_id;
    const params = new URLSearchParams({ view, execution: item.execution_id, testCase });
    if (item.data_set_iteration_index != null || item.data_set_iteration_key) {
      params.set("iteration", executionCaseInstanceKey(testCase, item.data_set_iteration_index, item.data_set_iteration_key));
    }
    navigate(`/executions?${params.toString()}`);
  };

  const columns: Array<DataTableColumn<TraceabilityRunHistoryItem>> = [
    {
      key: "run",
      label: "Run",
      canToggle: false,
      sortValue: (item) => item.execution_name,
      render: (item) => (
        <div className="traceability-run-name">
          <DisplayIdBadge value={item.execution_display_id || item.execution_id} />
          <strong>{item.execution_name}</strong>
        </div>
      )
    },
    {
      key: "testCase",
      label: "Test case",
      sortValue: (item) => item.test_case_title,
      render: (item) => <div className="traceability-run-name"><strong>{item.test_case_title}</strong>{item.data_set_iteration_index != null && !item.derived ? <small>Data row {item.data_set_iteration_index + 1}</small> : null}</div>
    },
    {
      key: "result",
      label: "Result",
      sortValue: (item) => item.result_status,
      render: (item) => <div className="traceability-run-name"><StatusBadge value={item.result_status} />{item.derived ? <small>Via {item.source_display_id || "linked automation"}</small> : null}</div>
    },
    {
      key: "runStatus",
      label: "Run status",
      defaultVisible: false,
      render: (item) => <StatusBadge value={item.execution_status || "queued"} />
    },
    {
      key: "defects",
      label: "Defects",
      sortValue: (item) => item.defects.length,
      render: (item) => item.defects.length
    },
    {
      key: "started",
      label: "Started",
      sortValue: (item) => item.result_started_at || item.started_at || item.result_created_at || "",
      render: (item) => formatTimestamp(item.result_started_at || item.started_at || item.result_created_at)
    },
    {
      key: "duration",
      label: "Duration",
      sortValue: (item) => durationMsFor(item),
      render: (item) => formatDurationMs(durationMsFor(item))
    },
    {
      key: "source_duration_ms",
      label: "Source duration",
      defaultVisible: false,
      sortValue: (item) => item.source_duration_ms ?? null,
      render: (item) => formatDurationMs(item.source_duration_ms ?? null)
    },
    {
      key: "release",
      label: "Release",
      defaultVisible: false,
      render: (item) => item.release || "—"
    }
  ];

  if (historyQuery.isLoading) {
    return <LoadingState label="Loading run history" />;
  }

  if (historyQuery.isError) {
    return <div className="empty-state compact">Run history could not be loaded.</div>;
  }

  if (!canView) return <p className="muted">Run history is unavailable.</p>;

  const healthTrend = (
    <section className={`story-run-health-trend execution-health-overview is-${runHealth.direction} health-${runHealth.health.tone}`} aria-label={`${testCaseId ? "Test case" : "Story"} execution health trend`}>
        <header className="execution-health-header">
          <div>
            <span>Execution health</span>
            <strong>{runHealth.health.label}</strong>
            <p>{runHealth.finalized
              ? `${runHealth.recentRate ?? "—"}% pass rate across the latest ${Math.min(runHealth.finalized, 5)} finalized outcomes${runHealth.defectCount ? ` · ${runHealth.defectCount} linked ${runHealth.defectCount === 1 ? "Defect" : "Defects"}` : ""}.`
              : "Finalized outcomes will establish the first health signal."}</p>
          </div>
          {runHealth.rateDelta !== null ? <span className="story-run-trend-direction">{runHealth.direction}</span> : null}
        </header>
        <div className="story-run-health-summary execution-health-metrics">
          <div><span>Recent pass rate</span><strong>{runHealth.recentRate === null ? "—" : `${runHealth.recentRate}%`}</strong><small>Latest {Math.min(runHealth.finalized, 5)} finalized</small></div>
          <div><span>Movement</span><strong>{runHealth.rateDelta === null ? "—" : `${runHealth.rateDelta > 0 ? "+" : ""}${runHealth.rateDelta} pp`}</strong><small>Versus previous window</small></div>
          <div><span>Current streak</span><strong>{runHealth.streak || "—"}</strong><small>{runHealth.latestStatus ? `${runHealth.latestStatus} outcomes` : "No outcome yet"}</small></div>
          <div><span>Median duration</span><strong>{formatDurationMs(runHealth.medianDurationMs)}</strong><small>Latest finalized window</small></div>
        </div>
        {(runHealth.recentRate !== null || runHealth.previousRate !== null) ? (
          <div className="execution-health-comparison" aria-label="Recent pass rate compared with the previous five finalized outcomes">
            <div><span>Previous 5</span><div><i style={{ width: `${runHealth.previousRate || 0}%` }} /></div><strong>{runHealth.previousRate === null ? "—" : `${runHealth.previousRate}%`}</strong></div>
            <div className="is-current"><span>Recent 5</span><div><i style={{ width: `${runHealth.recentRate || 0}%` }} /></div><strong>{runHealth.recentRate === null ? "—" : `${runHealth.recentRate}%`}</strong></div>
          </div>
        ) : null}
        {runHealth.recent.length ? (
          <div className="execution-health-timeline-block">
            <div className="execution-health-timeline-heading"><strong>Outcome timeline</strong><span>Oldest to newest · select a state to inspect the run</span></div>
            <ol className="story-run-trend-plot execution-health-timeline" aria-label={`Last ${runHealth.recent.length} run outcomes, oldest to newest`}>
            {runHealth.recent.map((row, index) => {
              const status = String(row.result_status || "unknown").toLowerCase();
              return (
                <li className={`is-${status}`} key={`${row.id}:${index}`}>
                  <button aria-label={`${formatTimestamp(row.started_at || row.result_created_at)}: ${row.result_status}. Open ${row.execution_name}`} onClick={() => openRun(row)} title={`${row.execution_name} · ${row.result_status} · ${formatTimestamp(row.started_at || row.result_created_at)}`} type="button">
                    <span aria-hidden="true" />
                  </button>
                </li>
              );
            })}
            </ol>
            <div className="execution-health-legend" aria-label="Outcome legend"><span className="is-passed">Passed</span><span className="is-failed">Failed / error</span><span className="is-blocked">Blocked</span><span className="is-skipped">Skipped</span></div>
          </div>
        ) : <div className="story-run-trend-empty">Run outcomes will form a health trend here after the first linked execution.</div>}
    </section>
  );
  return (
    <div className="traceability-run-history">
      {compact ? null : healthTrend}
      <div className="traceability-section-toolbar">
        <ActivityIcon />
        <strong>{filteredRows.length} of {rows.length} run outcome{rows.length === 1 ? "" : "s"}</strong>
      </div>
      <div className="traceability-search-row traceability-run-filter-row">
        <label className="traceability-search-input">
          <SearchIcon />
          <input
            onChange={(event) => setSearchTerm(event.target.value)}
            placeholder="Search runs, test cases, defects, release"
            value={searchTerm}
          />
        </label>
        <label className="requirement-link-filter-field">
          <span>Result</span>
          <select value={resultFilter} onChange={(event) => setResultFilter(event.target.value)}>
            <option value="all">All results</option>
            {resultOptions.map((result) => (
              <option key={result} value={result}>{result}</option>
            ))}
          </select>
        </label>
        <button
          className="ghost-button"
          disabled={!searchTerm.trim() && resultFilter === "all"}
          onClick={() => {
            setSearchTerm("");
            setResultFilter("all");
          }}
          type="button"
        >
          <span>Clear filters</span>
        </button>
      </div>
      <DataTable
        columns={columns}
        emptyMessage="No historical run outcome is linked to this item."
        getRowKey={(item) => item.id}
        hideToolbarCopy
        onRowClick={openRun}
        renderRowActions={(item) => (
          <CatalogActionMenu
            actions={[
              {
                label: "Open run",
                description: "Open this historical outcome in Test Runs.",
                icon: <OpenIcon />,
                onClick: () => openRun(item)
              }
            ]}
            label={`${item.execution_name} actions`}
          />
        )}
        rows={filteredRows}
        storageKey={`hellotest:traceability-runs:${requirementId ? "requirement" : "test-case"}`}
      />
      {compact && rows.length ? <details className="automation-run-profile">
        <summary>Execution health{runHealth.recentRate === null ? "" : ` · ${runHealth.recentRate}% recent pass rate`}</summary>
        {healthTrend}
      </details> : null}
    </div>
  );
}
