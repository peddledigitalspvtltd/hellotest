import { ChangeEvent, FormEvent, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@hellotest/platform/frontend/src/auth/AuthContext";
import {
  ActivityIcon,
  AddIcon,
  ExportIcon,
  GithubIcon,
  GoogleDriveIcon,
  ImportIcon,
  MailIcon,
  PlugIcon,
  SparkIcon,
  UsersIcon
} from "@hellotest/platform/frontend/src/platform/components/AppIcons";
import { CatalogSearchFilter } from "@hellotest/platform/frontend/src/shared/components/CatalogSearchFilter";
import { CatalogSelectionControls } from "@hellotest/platform/frontend/src/shared/components/CatalogSelectionControls";
import { CatalogViewToggle } from "@hellotest/platform/frontend/src/shared/components/CatalogViewToggle";
import { DataTable, type DataTableColumn, type DataTableRowGroup } from "@hellotest/platform/frontend/src/shared/components/DataTable";
import { FormField } from "@hellotest/platform/frontend/src/shared/components/FormField";
import { PageHeader } from "@hellotest/platform/frontend/src/shared/components/PageHeader";
import { Panel } from "@hellotest/platform/frontend/src/shared/components/Panel";
import { StatusBadge } from "@hellotest/platform/frontend/src/shared/components/StatusBadge";
import { IntegrationConnectionTest } from "../components/IntegrationConnectionTest";
import { buildIntegrationConnectionInput } from "../lib/integrationConnection";
import { TileCardSkeletonGrid } from "@hellotest/platform/frontend/src/shared/components/TileCardSkeletonGrid";
import { ToastMessage } from "@hellotest/platform/frontend/src/shared/components/ToastMessage";
import { TileCardStatusIndicator } from "@hellotest/platform/frontend/src/shared/components/TileCardPrimitives";
import { WorkspaceBackButton, WorkspaceMasterDetail } from "@hellotest/platform/frontend/src/platform/components/WorkspaceMasterDetail";
import { useDeleteConfirmation } from "@hellotest/platform/frontend/src/shared/components/DeleteConfirmationDialog";
import { useDomainMetadata } from "@hellotest/platform/frontend/src/platform/hooks/useDomainMetadata";
import { useFeatureFlags } from "@hellotest/platform/frontend/src/platform/hooks/useFeatureFlags";
import { useCurrentProject } from "@hellotest/platform/frontend/src/platform/hooks/useCurrentProject";
import { api } from "@hellotest/platform/frontend/src/lib/api";
import { asArray } from "@hellotest/platform/frontend/src/shared/lib/collectionGuards";
import { areFeatureFlagsEnabled } from "@hellotest/platform/frontend/src/platform/lib/featureFlags";
import { buildBrowserUrl } from "../lib/integrationUrls";
import { hasPermission } from "@hellotest/platform/frontend/src/platform/lib/permissions";
import { isRovoIntegrationId } from "../lib/rovo";
import { readDefaultCatalogViewMode } from "@hellotest/platform/frontend/src/shared/lib/viewPreferences";
import type { Integration } from "@hellotest/platform/frontend/src/types";
import "./IntegrationsPage.rovo.css";

type IntegrationDraft = {
  type: Integration["type"];
  name: string;
  base_url: string;
  api_key: string;
  model: string;
  llm_project_id: string;
  llm_is_default: boolean;
  project_key: string;
  username: string;
  is_active: boolean;
  smtp_host: string;
  smtp_port: string;
  smtp_secure: boolean;
  smtp_password: string;
  sender_email: string;
  sender_name: string;
  google_client_id: string;
  sync_project_id: string;
  sync_schedule_mode: "manual" | "hourly" | "daily" | "weekly";
  google_drive_folder_id: string;
  github_owner: string;
  github_repo: string;
  github_branch: string;
  github_directory: string;
  github_file_extension: string;
  engine_project_id: string;
  engine_hellotest_api_base_url: string;
  engine_callback_url: string;
  engine_callback_secret: string;
  engine_active_web_engine: "playwright" | "selenium";
  engine_browser: "chromium" | "firefox" | "webkit";
  engine_headless: boolean;
  engine_healing_enabled: boolean;
  engine_max_repair_attempts: string;
  engine_trace_mode: "off" | "on" | "on-first-retry" | "retain-on-failure";
  engine_video_mode: "off" | "on" | "retain-on-failure";
  engine_screenshot_mode: "off" | "all" | "passed" | "failed";
  engine_capture_console: boolean;
  engine_capture_network: boolean;
  engine_artifact_retention_days: string;
  engine_run_timeout_seconds: string;
  engine_navigation_timeout_ms: string;
  engine_action_timeout_ms: string;
  engine_assertion_timeout_ms: string;
  engine_recovery_wait_ms: string;
  engine_domcontentloaded_wait_ms: string;
  engine_network_idle_wait_ms: string;
  engine_max_video_attachment_mb: string;
  engine_queue_poll_interval_minutes: string;
  engine_max_api_workers: string;
  engine_max_web_workers: string;
  engine_max_android_workers: string;
  engine_live_view_url: string;
  engine_mobile_engine_url: string;
  engine_mobile_cloud_provider: "none" | "saucelabs" | "lambdatest" | "browserstack" | "crossbrowser" | "other";
  engine_mobile_remote_url: string;
  engine_mobile_username: string;
  engine_mobile_access_key: string;
  engine_mobile_device_name: string;
  engine_mobile_platform_version: string;
  engine_android_app: string;
  cloud_run_provider: "browserstack" | "lambdatest" | "saucelabs" | "crossbrowser" | "other";
  cloud_run_project_id: string;
  cloud_run_remote_url: string;
  cloud_run_username: string;
  cloud_run_access_key: string;
  cloud_run_browser: string;
  cloud_run_os: string;
  cloud_run_device_name: string;
  cloud_run_platform_version: string;
  cloud_run_build_name: string;
  cloud_run_session_name: string;
  ops_project_id: string;
  ops_events_path: string;
  ops_health_path: string;
  ops_api_key_header: string;
  ops_api_key_prefix: string;
  ops_service_name: string;
  ops_environment: string;
  ops_timeout_ms: string;
  ops_emit_step_events: boolean;
  ops_emit_case_events: boolean;
  ops_emit_suite_events: boolean;
  ops_emit_run_events: boolean;
};

type IntegrationTypeDefinition = {
  value: Integration["type"];
  label: string;
  description?: string;
  icon?: string;
  defaults?: Record<string, unknown>;
};

type IntegrationCategoryKey = "workflow" | "ai" | "notification" | "sso" | "backup" | "repository" | "testgrid" | "ops";
type IntegrationTypeFilter = "all" | IntegrationCategoryKey;

const DEFAULT_INTEGRATION_TYPE: Integration["type"] = "llm";
const MASKED_SECRET_VALUE = "********";
const isMaskedSecretValue = (value: string) => value.trim() === MASKED_SECRET_VALUE || /^[*•●]{6,}$/.test(value.trim());

const INTEGRATION_CATEGORY_DEFINITIONS: Array<{
  value: IntegrationCategoryKey;
  label: string;
  description: string;
  defaultProvider: Integration["type"];
}> = [
  { value: "workflow", label: "Credentials", description: "Project HTTP API endpoints and managed credentials.", defaultProvider: "http" },
  { value: "ai", label: "AI Providers", description: "Direct LLM providers used by HelloTest AI flows.", defaultProvider: "llm" },
  { value: "testgrid", label: "TestGrid", description: "Local, remote, and cloud execution grid providers.", defaultProvider: "testengine" },
  { value: "repository", label: "Repository", description: "Source control providers for automation code sync.", defaultProvider: "github" },
  { value: "sso", label: "SSO", description: "Single sign-on identity providers.", defaultProvider: "google_auth" },
  { value: "backup", label: "Backup", description: "Workspace and project backup providers.", defaultProvider: "google_drive" },
  { value: "notification", label: "Notifications", description: "Outbound mail and notification delivery providers.", defaultProvider: "email" },
  { value: "ops", label: "OPS", description: "Operational telemetry and event sink providers.", defaultProvider: "ops" }
];

function getIntegrationCategoryKey(type: Integration["type"]): IntegrationCategoryKey {
  switch (type) {
    case "mcp":
    case "http":
      return "workflow";
    case "testengine":
    case "cloudrun":
    case "local-desktop":
      return "testgrid";
    case "github":
      return "repository";
    case "google_auth":
      return "sso";
    case "google_drive":
      return "backup";
    case "email":
      return "notification";
    case "ops":
      return "ops";
    case "llm":
    default:
      return "ai";
  }
}

function getIntegrationCategoryDefinition(value: IntegrationTypeFilter) {
  return value === "all" ? null : INTEGRATION_CATEGORY_DEFINITIONS.find((definition) => definition.value === value) || null;
}

function getIntegrationProvidersForCategory(category: IntegrationCategoryKey, definitions: IntegrationTypeDefinition[]) {
  return definitions.filter((definition) => getIntegrationCategoryKey(definition.value) === category);
}

const getIntegrationTypeDefinition = (type: Integration["type"], definitions: IntegrationTypeDefinition[]) =>
  definitions.find((definition) => definition.value === type);

const getLlmDefaultBaseUrl = (definitions: IntegrationTypeDefinition[]) => {
  const llmDefaults = getIntegrationTypeDefinition("llm", definitions)?.defaults || {};
  return typeof llmDefaults.base_url === "string" ? llmDefaults.base_url : "";
};

const buildEmptyDraft = (
  definitions: IntegrationTypeDefinition[],
  preferredType: Integration["type"] = DEFAULT_INTEGRATION_TYPE
): IntegrationDraft => {
  const defaultType = (
    getIntegrationTypeDefinition(preferredType, definitions)?.value ||
    definitions[0]?.value ||
    DEFAULT_INTEGRATION_TYPE
  ) as Integration["type"];
  const llmDefaults = getIntegrationTypeDefinition("llm", definitions)?.defaults || {};
  const emailDefaults = getIntegrationTypeDefinition("email", definitions)?.defaults || {};
  const testEngineDefaults = getIntegrationTypeDefinition("testengine", definitions)?.defaults || {};
  const cloudRunDefaults = getIntegrationTypeDefinition("cloudrun", definitions)?.defaults || {};
  const opsDefaults = getIntegrationTypeDefinition("ops", definitions)?.defaults || {};

  return {
    type: defaultType,
    name: "",
    base_url: defaultType === "llm" && typeof llmDefaults.base_url === "string" ? llmDefaults.base_url : "",
    api_key: "",
    model: "",
    llm_project_id: "",
    llm_is_default: false,
    project_key: "",
    username: "",
    is_active: true,
    smtp_host: "",
    smtp_port: String(emailDefaults.smtp_port ?? "587"),
    smtp_secure: false,
    smtp_password: "",
    sender_email: typeof emailDefaults.sender_email === "string" ? emailDefaults.sender_email : "",
    sender_name: typeof emailDefaults.sender_name === "string" ? emailDefaults.sender_name : "",
    google_client_id: "",
    sync_project_id: "",
    sync_schedule_mode: "manual",
    google_drive_folder_id: "",
    github_owner: "",
    github_repo: "",
    github_branch: "main",
    github_directory: "hellotest-sync",
    github_file_extension: "ts",
    engine_project_id: "",
    engine_hellotest_api_base_url: "",
    engine_callback_url: "",
    engine_callback_secret: "",
    engine_active_web_engine: (typeof testEngineDefaults.active_web_engine === "string" ? testEngineDefaults.active_web_engine : "playwright") as IntegrationDraft["engine_active_web_engine"],
    engine_browser: (typeof testEngineDefaults.browser === "string" ? testEngineDefaults.browser : "chromium") as IntegrationDraft["engine_browser"],
    engine_headless: testEngineDefaults.headless === true,
    engine_healing_enabled: testEngineDefaults.healing_enabled !== false,
    engine_max_repair_attempts: String(testEngineDefaults.max_repair_attempts ?? "2"),
    engine_trace_mode: (typeof testEngineDefaults.trace_mode === "string" ? testEngineDefaults.trace_mode : "on-first-retry") as IntegrationDraft["engine_trace_mode"],
    engine_video_mode: (typeof testEngineDefaults.video_mode === "string" ? testEngineDefaults.video_mode : "retain-on-failure") as IntegrationDraft["engine_video_mode"],
    engine_screenshot_mode: (typeof testEngineDefaults.screenshot_mode === "string" ? testEngineDefaults.screenshot_mode : "all") as IntegrationDraft["engine_screenshot_mode"],
    engine_capture_console: testEngineDefaults.capture_console !== false,
    engine_capture_network: testEngineDefaults.capture_network !== false,
    engine_artifact_retention_days: String(testEngineDefaults.artifact_retention_days ?? "14"),
    engine_run_timeout_seconds: String(testEngineDefaults.run_timeout_seconds ?? "1800"),
    engine_navigation_timeout_ms: String(testEngineDefaults.navigation_timeout_ms ?? "30000"),
    engine_action_timeout_ms: String(testEngineDefaults.action_timeout_ms ?? "5000"),
    engine_assertion_timeout_ms: String(testEngineDefaults.assertion_timeout_ms ?? "10000"),
    engine_recovery_wait_ms: String(testEngineDefaults.recovery_wait_ms ?? "750"),
    engine_domcontentloaded_wait_ms: String(testEngineDefaults.domcontentloaded_wait_ms ?? "5000"),
    engine_network_idle_wait_ms: String(testEngineDefaults.network_idle_wait_ms ?? "1500"),
    engine_max_video_attachment_mb: String(testEngineDefaults.max_video_attachment_mb ?? "25"),
    engine_queue_poll_interval_minutes: String(testEngineDefaults.queue_poll_interval_minutes ?? "5"),
    engine_max_api_workers: String(testEngineDefaults.max_api_workers ?? "10"),
    engine_max_web_workers: String(testEngineDefaults.max_web_workers ?? "5"),
    engine_max_android_workers: String(testEngineDefaults.max_android_workers ?? "2"),
    engine_live_view_url: "",
    engine_mobile_engine_url: "http://mobile-engine:4312",
    engine_mobile_cloud_provider: "none",
    engine_mobile_remote_url: "",
    engine_mobile_username: "",
    engine_mobile_access_key: "",
    engine_mobile_device_name: "",
    engine_mobile_platform_version: "",
    engine_android_app: "",
    cloud_run_provider: (typeof cloudRunDefaults.provider === "string" ? cloudRunDefaults.provider : "browserstack") as IntegrationDraft["cloud_run_provider"],
    cloud_run_project_id: "",
    cloud_run_remote_url: typeof cloudRunDefaults.remote_url === "string" ? cloudRunDefaults.remote_url : "",
    cloud_run_username: "",
    cloud_run_access_key: "",
    cloud_run_browser: typeof cloudRunDefaults.browser === "string" ? cloudRunDefaults.browser : "Chrome",
    cloud_run_os: typeof cloudRunDefaults.os === "string" ? cloudRunDefaults.os : "Windows",
    cloud_run_device_name: "",
    cloud_run_platform_version: "",
    cloud_run_build_name: "",
    cloud_run_session_name: "",
    ops_project_id: "",
    ops_events_path: typeof opsDefaults.events_path === "string" ? opsDefaults.events_path : "/api/v1/events",
    ops_health_path: typeof opsDefaults.health_path === "string" ? opsDefaults.health_path : "/health",
    ops_api_key_header: typeof opsDefaults.api_key_header === "string" ? opsDefaults.api_key_header : "Authorization",
    ops_api_key_prefix: typeof opsDefaults.api_key_prefix === "string" ? opsDefaults.api_key_prefix : "Bearer",
    ops_service_name: typeof opsDefaults.service_name === "string" ? opsDefaults.service_name : "hellotest-testengine",
    ops_environment: typeof opsDefaults.environment === "string" ? opsDefaults.environment : "production",
    ops_timeout_ms: String(opsDefaults.timeout_ms ?? "4000"),
    ops_emit_step_events: opsDefaults.emit_step_events !== false,
    ops_emit_case_events: opsDefaults.emit_case_events !== false,
    ops_emit_suite_events: opsDefaults.emit_suite_events !== false,
    ops_emit_run_events: opsDefaults.emit_run_events !== false
  };
};

function getIntegrationTypeLabel(type: Integration["type"], definitions: IntegrationTypeDefinition[]) {
  return getIntegrationTypeDefinition(type, definitions)?.label || type;
}

function IntegrationBadgeSvg({
  children
}: {
  children: ReactNode;
}) {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height="18"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.9"
      viewBox="0 0 24 24"
      width="18"
    >
      {children}
    </svg>
  );
}

function TestEngineIntegrationIcon() {
  return (
    <IntegrationBadgeSvg>
      <rect height="8" rx="2" width="14" x="5" y="4" />
      <path d="M8 20h8" />
      <path d="M12 12v8" />
      <path d="m10 8 4 2-4 2Z" />
    </IntegrationBadgeSvg>
  );
}

function CloudRunIntegrationIcon() {
  return (
    <IntegrationBadgeSvg>
      <path d="M8 17.5H7a4 4 0 0 1-.5-8 5.5 5.5 0 0 1 10.4-1.8A4.5 4.5 0 0 1 17 17.5h-1" />
      <path d="m10 12 4 2-4 2Z" />
      <path d="M14 14h4" />
    </IntegrationBadgeSvg>
  );
}

function GoogleAuthIntegrationIcon() {
  return (
    <IntegrationBadgeSvg>
      <path d="M12 4.5 6.5 7v4.2c0 3.4 2.2 6.5 5.5 7.8 3.3-1.3 5.5-4.4 5.5-7.8V7Z" />
      <path d="m9.5 11.8 1.7 1.7 3.3-3.3" />
    </IntegrationBadgeSvg>
  );
}

function getIntegrationBadgeIcon(type: Integration["type"]) {
  switch (type) {
    case "mcp":
    case "http":
      return <PlugIcon size={18} />;
    case "llm":
      return <SparkIcon size={18} />;
    case "email":
      return <MailIcon size={18} />;
    case "google_auth":
      return <GoogleAuthIntegrationIcon />;
    case "google_drive":
      return <GoogleDriveIcon size={18} />;
    case "github":
      return <GithubIcon size={18} />;
    case "testengine":
    case "local-desktop":
      return <TestEngineIntegrationIcon />;
    case "cloudrun":
      return <CloudRunIntegrationIcon />;
    case "ops":
      return <ActivityIcon size={18} />;
    default:
      return <UsersIcon size={18} />;
  }
}

function buildReadableIntegrationUrl(baseUrl?: string | null, path?: string | null) {
  const normalizedBaseUrl = String(baseUrl || "").trim();

  if (!normalizedBaseUrl) {
    return "";
  }

  try {
    const base = new URL(normalizedBaseUrl);
    return new URL(String(path || "/health").trim() || "/", base).toString();
  } catch {
    return "";
  }
}

function buildReadableIntegrationBrowserUrl(integration: Integration | null | undefined, path?: string | null) {
  return buildBrowserUrl(integration, String(path || "/health").trim() || "/", [
    "ops_public_base_url",
    "public_base_url",
    "recorder_public_base_url",
    "live_view_url"
  ]);
}

function buildTestEngineLiveViewUrl(baseUrl: string, provider: IntegrationDraft["engine_active_web_engine"]) {
  const normalizedBaseUrl = String(baseUrl || "").trim();

  if (!normalizedBaseUrl) {
    return "";
  }

  try {
    const parsed = new URL(normalizedBaseUrl);

    if (provider === "selenium") {
      parsed.port = "7900";
      parsed.pathname = "/";
      parsed.search = "?autoconnect=1&resize=scale";
      parsed.hash = "";
      return parsed.toString();
    }

    parsed.pathname = "/api/v1/live-session";
    parsed.search = "?provider=playwright";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function isAutoDerivedLiveViewUrl(value: string) {
  const normalized = value.trim();
  return !normalized || normalized.includes(":7900/") || normalized.includes("/api/v1/live-session");
}

function isLiveViewUrlCompatible(value: string, provider: IntegrationDraft["engine_active_web_engine"]) {
  const normalized = value.trim();

  if (!normalized) {
    return false;
  }

  if (provider === "playwright") {
    return !normalized.includes(":7900/") && !normalized.toLowerCase().includes("vnc");
  }

  return !normalized.includes("/api/v1/live-session");
}

function applyDraftDefaultsForType(type: Integration["type"], current: IntegrationDraft, definitions: IntegrationTypeDefinition[]): IntegrationDraft {
  const llmDefaults = getIntegrationTypeDefinition("llm", definitions)?.defaults || {};
  const emailDefaults = getIntegrationTypeDefinition("email", definitions)?.defaults || {};
  const testEngineDefaults = getIntegrationTypeDefinition("testengine", definitions)?.defaults || {};
  const cloudRunDefaults = getIntegrationTypeDefinition("cloudrun", definitions)?.defaults || {};
  const opsDefaults = getIntegrationTypeDefinition("ops", definitions)?.defaults || {};
  const llmDefaultBaseUrl = getLlmDefaultBaseUrl(definitions);
  const nextBaseUrl = current.base_url === llmDefaultBaseUrl ? "" : current.base_url;

  if (type === "llm") {
    return {
      ...current,
      type,
      base_url: current.base_url || (typeof llmDefaults.base_url === "string" ? llmDefaults.base_url : "")
    };
  }

  if (type === "email") {
    return {
      ...current,
      type,
      base_url: nextBaseUrl,
      smtp_port: current.smtp_port || String(emailDefaults.smtp_port ?? "587"),
      sender_email: current.sender_email || (typeof emailDefaults.sender_email === "string" ? emailDefaults.sender_email : ""),
      sender_name: current.sender_name || (typeof emailDefaults.sender_name === "string" ? emailDefaults.sender_name : "")
    };
  }

  if (type === "google_drive") {
    return {
      ...current,
      type,
      base_url: nextBaseUrl,
      sync_schedule_mode: current.sync_schedule_mode || "manual"
    };
  }

  if (type === "github") {
    return {
      ...current,
      type,
      base_url: nextBaseUrl,
      github_branch: current.github_branch || "main",
      github_directory: current.github_directory || "hellotest-sync",
      github_file_extension: current.github_file_extension || "ts",
      sync_schedule_mode: current.sync_schedule_mode || "manual"
    };
  }

  if (type === "testengine") {
    return {
      ...current,
      type,
      base_url: nextBaseUrl,
      engine_active_web_engine: (current.engine_active_web_engine || String(testEngineDefaults.active_web_engine || "playwright")) as IntegrationDraft["engine_active_web_engine"],
      engine_browser: (current.engine_browser || String(testEngineDefaults.browser || "chromium")) as IntegrationDraft["engine_browser"],
      engine_headless: current.engine_headless,
      engine_healing_enabled: current.engine_healing_enabled,
      engine_max_repair_attempts: current.engine_max_repair_attempts || String(testEngineDefaults.max_repair_attempts ?? "2"),
      engine_trace_mode: (current.engine_trace_mode || String(testEngineDefaults.trace_mode || "on-first-retry")) as IntegrationDraft["engine_trace_mode"],
      engine_video_mode: (current.engine_video_mode || String(testEngineDefaults.video_mode || "retain-on-failure")) as IntegrationDraft["engine_video_mode"],
      engine_screenshot_mode: (current.engine_screenshot_mode || String(testEngineDefaults.screenshot_mode || "all")) as IntegrationDraft["engine_screenshot_mode"],
      engine_capture_console: current.engine_capture_console,
      engine_capture_network: current.engine_capture_network,
      engine_artifact_retention_days: current.engine_artifact_retention_days || String(testEngineDefaults.artifact_retention_days ?? "14"),
      engine_run_timeout_seconds: current.engine_run_timeout_seconds || String(testEngineDefaults.run_timeout_seconds ?? "1800"),
      engine_navigation_timeout_ms: current.engine_navigation_timeout_ms || String(testEngineDefaults.navigation_timeout_ms ?? "30000"),
      engine_action_timeout_ms: current.engine_action_timeout_ms || String(testEngineDefaults.action_timeout_ms ?? "5000"),
      engine_assertion_timeout_ms: current.engine_assertion_timeout_ms || String(testEngineDefaults.assertion_timeout_ms ?? "10000"),
      engine_recovery_wait_ms: current.engine_recovery_wait_ms || String(testEngineDefaults.recovery_wait_ms ?? "750"),
      engine_domcontentloaded_wait_ms: current.engine_domcontentloaded_wait_ms || String(testEngineDefaults.domcontentloaded_wait_ms ?? "5000"),
      engine_network_idle_wait_ms: current.engine_network_idle_wait_ms || String(testEngineDefaults.network_idle_wait_ms ?? "1500"),
      engine_max_video_attachment_mb: current.engine_max_video_attachment_mb || String(testEngineDefaults.max_video_attachment_mb ?? "25"),
      engine_queue_poll_interval_minutes: current.engine_queue_poll_interval_minutes || String(testEngineDefaults.queue_poll_interval_minutes ?? "5")
    };
  }

  if (type === "ops") {
    return {
      ...current,
      type,
      base_url: "",
      ops_events_path: current.ops_events_path || String(opsDefaults.events_path || "/api/v1/events"),
      ops_health_path: current.ops_health_path || String(opsDefaults.health_path || "/health"),
      ops_api_key_header: current.ops_api_key_header || String(opsDefaults.api_key_header || "Authorization"),
      ops_api_key_prefix:
        current.ops_api_key_prefix === ""
          ? ""
          : current.ops_api_key_prefix || String(opsDefaults.api_key_prefix || "Bearer"),
      ops_service_name: current.ops_service_name || String(opsDefaults.service_name || "hellotest-testengine"),
      ops_environment: current.ops_environment || String(opsDefaults.environment || "production"),
      ops_timeout_ms: current.ops_timeout_ms || String(opsDefaults.timeout_ms ?? "4000"),
      ops_emit_step_events: current.ops_emit_step_events,
      ops_emit_case_events: current.ops_emit_case_events,
      ops_emit_suite_events: current.ops_emit_suite_events,
      ops_emit_run_events: current.ops_emit_run_events
    };
  }

  if (type === "cloudrun") {
    return {
      ...current,
      type,
      base_url: current.base_url === llmDefaultBaseUrl ? "" : current.base_url,
      cloud_run_provider: (current.cloud_run_provider || String(cloudRunDefaults.provider || "browserstack")) as IntegrationDraft["cloud_run_provider"],
      cloud_run_remote_url: current.cloud_run_remote_url || String(cloudRunDefaults.remote_url || ""),
      cloud_run_browser: current.cloud_run_browser || String(cloudRunDefaults.browser || "Chrome"),
      cloud_run_os: current.cloud_run_os || String(cloudRunDefaults.os || "Windows")
    };
  }

  return {
    ...current,
    type,
    base_url: nextBaseUrl
  };
}

function getDraftFromIntegration(
  integration: Integration,
  definitions: IntegrationTypeDefinition[],
  preferredType: Integration["type"] = DEFAULT_INTEGRATION_TYPE
): IntegrationDraft {
  const config: Record<string, unknown> = integration.config || {};
  const emptyDraft = buildEmptyDraft(definitions, preferredType);
  const storedEngineProvider = (typeof config.active_web_engine === "string" ? config.active_web_engine : emptyDraft.engine_active_web_engine) as IntegrationDraft["engine_active_web_engine"];
  const storedLiveViewUrl = typeof config.live_view_url === "string" ? config.live_view_url : "";

  return applyDraftDefaultsForType(integration.type, {
    ...emptyDraft,
    type: integration.type,
    name: integration.name,
    base_url: integration.base_url || (integration.type === "llm" ? emptyDraft.base_url : ""),
    api_key: integration.api_key || "",
    model: integration.model || "",
    llm_project_id: typeof config.project_id === "string" ? config.project_id : "",
    llm_is_default: integration.is_default === true,
    project_key: integration.project_key || "",
    username: integration.username || "",
    is_active: integration.is_active,
    smtp_host: typeof config.host === "string" ? config.host : "",
    smtp_port:
      typeof config.port === "number"
        ? String(config.port)
        : typeof config.port === "string"
          ? config.port
          : emptyDraft.smtp_port,
    smtp_secure: Boolean(config.secure),
    smtp_password: typeof config.password === "string" ? config.password : "",
    sender_email: typeof config.sender_email === "string" ? config.sender_email : emptyDraft.sender_email,
    sender_name: typeof config.sender_name === "string" ? config.sender_name : emptyDraft.sender_name,
    google_client_id: typeof config.client_id === "string" ? config.client_id : "",
    sync_project_id: typeof config.project_id === "string" ? config.project_id : "",
    sync_schedule_mode: (typeof config.schedule_mode === "string" ? config.schedule_mode : emptyDraft.sync_schedule_mode) as IntegrationDraft["sync_schedule_mode"],
    google_drive_folder_id: typeof config.folder_id === "string" ? config.folder_id : "",
    github_owner: typeof config.owner === "string" ? config.owner : "",
    github_repo: typeof config.repo === "string" ? config.repo : "",
    github_branch: typeof config.branch === "string" ? config.branch : emptyDraft.github_branch,
    github_directory: typeof config.directory === "string" ? config.directory : emptyDraft.github_directory,
    github_file_extension: typeof config.file_extension === "string" ? config.file_extension : emptyDraft.github_file_extension,
    engine_project_id: typeof config.project_id === "string" ? config.project_id : "",
    engine_hellotest_api_base_url: typeof config.hellotest_api_base_url === "string" ? config.hellotest_api_base_url : "",
    engine_callback_url: typeof config.callback_url === "string" ? config.callback_url : "",
    engine_callback_secret: typeof config.callback_secret === "string" ? config.callback_secret : "",
    engine_active_web_engine: storedEngineProvider,
    engine_browser: (typeof config.browser === "string" ? config.browser : emptyDraft.engine_browser) as IntegrationDraft["engine_browser"],
    engine_headless: typeof config.headless === "boolean" ? config.headless : emptyDraft.engine_headless,
    engine_healing_enabled: typeof config.healing_enabled === "boolean" ? config.healing_enabled : emptyDraft.engine_healing_enabled,
    engine_max_repair_attempts:
      typeof config.max_repair_attempts === "number"
        ? String(config.max_repair_attempts)
        : typeof config.max_repair_attempts === "string"
          ? config.max_repair_attempts
          : emptyDraft.engine_max_repair_attempts,
    engine_trace_mode: (typeof config.trace_mode === "string" ? config.trace_mode : emptyDraft.engine_trace_mode) as IntegrationDraft["engine_trace_mode"],
    engine_video_mode: (typeof config.video_mode === "string" ? config.video_mode : emptyDraft.engine_video_mode) as IntegrationDraft["engine_video_mode"],
    engine_screenshot_mode: (typeof config.screenshot_mode === "string" ? config.screenshot_mode : emptyDraft.engine_screenshot_mode) as IntegrationDraft["engine_screenshot_mode"],
    engine_capture_console: typeof config.capture_console === "boolean" ? config.capture_console : emptyDraft.engine_capture_console,
    engine_capture_network: typeof config.capture_network === "boolean" ? config.capture_network : emptyDraft.engine_capture_network,
    engine_artifact_retention_days:
      typeof config.artifact_retention_days === "number"
        ? String(config.artifact_retention_days)
        : typeof config.artifact_retention_days === "string"
          ? config.artifact_retention_days
          : emptyDraft.engine_artifact_retention_days,
    engine_run_timeout_seconds:
      typeof config.run_timeout_seconds === "number"
        ? String(config.run_timeout_seconds)
        : typeof config.run_timeout_seconds === "string"
          ? config.run_timeout_seconds
          : emptyDraft.engine_run_timeout_seconds,
    engine_navigation_timeout_ms:
      typeof config.navigation_timeout_ms === "number"
        ? String(config.navigation_timeout_ms)
        : typeof config.navigation_timeout_ms === "string"
          ? config.navigation_timeout_ms
          : emptyDraft.engine_navigation_timeout_ms,
    engine_action_timeout_ms:
      typeof config.action_timeout_ms === "number"
        ? String(config.action_timeout_ms)
        : typeof config.action_timeout_ms === "string"
          ? config.action_timeout_ms
          : emptyDraft.engine_action_timeout_ms,
    engine_assertion_timeout_ms:
      typeof config.assertion_timeout_ms === "number"
        ? String(config.assertion_timeout_ms)
        : typeof config.assertion_timeout_ms === "string"
          ? config.assertion_timeout_ms
          : emptyDraft.engine_assertion_timeout_ms,
    engine_recovery_wait_ms:
      typeof config.recovery_wait_ms === "number"
        ? String(config.recovery_wait_ms)
        : typeof config.recovery_wait_ms === "string"
          ? config.recovery_wait_ms
          : emptyDraft.engine_recovery_wait_ms,
    engine_domcontentloaded_wait_ms: String(config.domcontentloaded_wait_ms ?? emptyDraft.engine_domcontentloaded_wait_ms),
    engine_network_idle_wait_ms: String(config.network_idle_wait_ms ?? emptyDraft.engine_network_idle_wait_ms),
    engine_max_video_attachment_mb:
      typeof config.max_video_attachment_mb === "number"
        ? String(config.max_video_attachment_mb)
        : typeof config.max_video_attachment_mb === "string"
          ? config.max_video_attachment_mb
          : emptyDraft.engine_max_video_attachment_mb,
    engine_queue_poll_interval_minutes:
      typeof config.queue_poll_interval_minutes === "number"
        ? String(config.queue_poll_interval_minutes)
        : typeof config.queue_poll_interval_minutes === "string"
          ? config.queue_poll_interval_minutes
          : emptyDraft.engine_queue_poll_interval_minutes,
    engine_max_api_workers:
      typeof config.max_api_workers === "number"
        ? String(config.max_api_workers)
        : typeof config.max_api_workers === "string"
          ? config.max_api_workers
          : emptyDraft.engine_max_api_workers,
    engine_max_web_workers:
      typeof config.max_web_workers === "number"
        ? String(config.max_web_workers)
        : typeof config.max_web_workers === "string"
          ? config.max_web_workers
          : emptyDraft.engine_max_web_workers,
    engine_max_android_workers:
      typeof config.max_android_workers === "number"
        ? String(config.max_android_workers)
        : typeof config.max_android_workers === "string"
          ? config.max_android_workers
          : emptyDraft.engine_max_android_workers,
    engine_live_view_url: isLiveViewUrlCompatible(storedLiveViewUrl, storedEngineProvider)
      ? storedLiveViewUrl
      : buildTestEngineLiveViewUrl(integration.base_url || "", storedEngineProvider),
    engine_mobile_engine_url: typeof config.mobile_engine_url === "string" ? config.mobile_engine_url : emptyDraft.engine_mobile_engine_url,
    engine_mobile_cloud_provider: (typeof config.mobile_cloud_provider === "string" ? config.mobile_cloud_provider : "none") as IntegrationDraft["engine_mobile_cloud_provider"],
    engine_mobile_remote_url: typeof config.mobile_remote_url === "string" ? config.mobile_remote_url : "",
    engine_mobile_username: typeof config.mobile_username === "string" ? config.mobile_username : "",
    engine_mobile_access_key: typeof config.mobile_access_key === "string" ? config.mobile_access_key : "",
    engine_mobile_device_name: typeof config.device_name === "string" ? config.device_name : "",
    engine_mobile_platform_version: typeof config.platform_version === "string" ? config.platform_version : "",
    engine_android_app: typeof config.android_app === "string" ? config.android_app : "",
    cloud_run_provider: (typeof config.provider === "string" ? config.provider : emptyDraft.cloud_run_provider) as IntegrationDraft["cloud_run_provider"],
    cloud_run_project_id: typeof config.project_id === "string" ? config.project_id : "",
    cloud_run_remote_url: typeof config.remote_url === "string" ? config.remote_url : integration.type === "cloudrun" ? integration.base_url || "" : "",
    cloud_run_username: integration.type === "cloudrun" ? integration.username || "" : "",
    cloud_run_access_key: integration.type === "cloudrun" ? integration.api_key || "" : "",
    cloud_run_browser: typeof config.browser === "string" ? config.browser : emptyDraft.cloud_run_browser,
    cloud_run_os: typeof config.os === "string" ? config.os : emptyDraft.cloud_run_os,
    cloud_run_device_name: typeof config.device_name === "string" ? config.device_name : "",
    cloud_run_platform_version: typeof config.platform_version === "string" ? config.platform_version : "",
    cloud_run_build_name: typeof config.build_name === "string" ? config.build_name : "",
    cloud_run_session_name: typeof config.session_name === "string" ? config.session_name : "",
    ops_project_id: typeof config.project_id === "string" ? config.project_id : "",
    ops_events_path: typeof config.events_path === "string" ? config.events_path : emptyDraft.ops_events_path,
    ops_health_path: typeof config.health_path === "string" ? config.health_path : emptyDraft.ops_health_path,
    ops_api_key_header: typeof config.api_key_header === "string" ? config.api_key_header : emptyDraft.ops_api_key_header,
    ops_api_key_prefix:
      typeof config.api_key_prefix === "string"
        ? config.api_key_prefix
        : emptyDraft.ops_api_key_prefix,
    ops_service_name: typeof config.service_name === "string" ? config.service_name : emptyDraft.ops_service_name,
    ops_environment: typeof config.environment === "string" ? config.environment : emptyDraft.ops_environment,
    ops_timeout_ms:
      typeof config.timeout_ms === "number"
        ? String(config.timeout_ms)
        : typeof config.timeout_ms === "string"
          ? config.timeout_ms
          : emptyDraft.ops_timeout_ms,
    ops_emit_step_events: typeof config.emit_step_events === "boolean" ? config.emit_step_events : emptyDraft.ops_emit_step_events,
    ops_emit_case_events: typeof config.emit_case_events === "boolean" ? config.emit_case_events : emptyDraft.ops_emit_case_events,
    ops_emit_suite_events: typeof config.emit_suite_events === "boolean" ? config.emit_suite_events : emptyDraft.ops_emit_suite_events,
    ops_emit_run_events: typeof config.emit_run_events === "boolean" ? config.emit_run_events : emptyDraft.ops_emit_run_events
  }, definitions);
}

function buildIntegrationConfig(draft: IntegrationDraft, definitions: IntegrationTypeDefinition[], includeMobileAppium = false): Record<string, unknown> {
  const emailDefaults = getIntegrationTypeDefinition("email", definitions)?.defaults || {};

  if (draft.type === "llm") {
    return {
      ...(draft.llm_project_id.trim() ? { project_id: draft.llm_project_id.trim() } : {})
    };
  }

  if (draft.type === "email") {
    return {
      host: draft.smtp_host.trim(),
      port: Number.parseInt(draft.smtp_port, 10),
      secure: draft.smtp_secure,
      ...(draft.smtp_password.trim() && !isMaskedSecretValue(draft.smtp_password) ? { password: draft.smtp_password } : {}),
      sender_email: draft.sender_email.trim() || String(emailDefaults.sender_email || ""),
      sender_name: draft.sender_name.trim() || String(emailDefaults.sender_name || "")
    };
  }

  if (draft.type === "google_auth") {
    return {
      client_id: draft.google_client_id.trim()
    };
  }

  if (draft.type === "google_drive") {
    return {
      project_id: draft.sync_project_id,
      folder_id: draft.google_drive_folder_id.trim(),
      schedule_mode: draft.sync_schedule_mode,
      include_requirements_csv: true,
      include_test_cases_csv: true
    };
  }

  if (draft.type === "github") {
    return {
      project_id: draft.sync_project_id,
      owner: draft.github_owner.trim(),
      repo: draft.github_repo.trim(),
      branch: draft.github_branch.trim() || "main",
      directory: draft.github_directory.trim() || "hellotest-sync",
      file_extension: draft.github_file_extension.trim() || "ts",
      schedule_mode: draft.sync_schedule_mode
    };
  }

  if (draft.type === "testengine" || draft.type === "local-desktop") {
    return {
      project_id: draft.engine_project_id || undefined,
      hellotest_api_base_url: draft.engine_hellotest_api_base_url.trim() || null,
      runner: draft.type === "local-desktop" ? "local" : "hybrid",
      dispatch_mode: "hellotest-pull",
      execution_scope: "api+web",
      active_web_engine: draft.engine_active_web_engine,
      browser: draft.engine_browser,
      headless: draft.engine_headless,
      healing_enabled: draft.engine_healing_enabled,
      max_repair_attempts: Number.parseInt(draft.engine_max_repair_attempts, 10) || 0,
      trace_mode: draft.engine_trace_mode,
      video_mode: draft.engine_video_mode,
      screenshot_mode: draft.engine_screenshot_mode,
      capture_console: draft.engine_capture_console,
      capture_network: draft.engine_capture_network,
      artifact_retention_days: Number.parseInt(draft.engine_artifact_retention_days, 10) || 7,
      run_timeout_seconds: Number.parseInt(draft.engine_run_timeout_seconds, 10) || 1800,
      navigation_timeout_ms: Number.parseInt(draft.engine_navigation_timeout_ms, 10) || 30000,
      action_timeout_ms: Number.parseInt(draft.engine_action_timeout_ms, 10) || 5000,
      assertion_timeout_ms: Number.parseInt(draft.engine_assertion_timeout_ms, 10) || 10000,
      recovery_wait_ms: Number.parseInt(draft.engine_recovery_wait_ms, 10) || 750,
      domcontentloaded_wait_ms: Number.parseInt(draft.engine_domcontentloaded_wait_ms, 10),
      network_idle_wait_ms: Number.parseInt(draft.engine_network_idle_wait_ms, 10),
      max_video_attachment_mb: Number.parseInt(draft.engine_max_video_attachment_mb, 10) || 25,
      queue_poll_interval_minutes: Number.parseFloat(draft.engine_queue_poll_interval_minutes) || 5,
      max_api_workers: Number.parseInt(draft.engine_max_api_workers, 10) || 10,
      max_web_workers: Number.parseInt(draft.engine_max_web_workers, 10) || 5,
      live_view_url: draft.engine_live_view_url.trim() || null,
      ...(includeMobileAppium ? {
        max_android_workers: Number.parseInt(draft.engine_max_android_workers, 10) || 2,
        mobile_engine_url: draft.engine_mobile_engine_url.trim() || null,
        mobile_cloud_provider: draft.engine_mobile_cloud_provider,
        mobile_remote_url: draft.engine_mobile_remote_url.trim() || null,
        mobile_username: draft.engine_mobile_username.trim() || null,
        mobile_access_key: isMaskedSecretValue(draft.engine_mobile_access_key) ? undefined : draft.engine_mobile_access_key.trim() || null,
        device_name: draft.engine_mobile_device_name.trim() || null,
        platform_version: draft.engine_mobile_platform_version.trim() || null,
        android_app: draft.engine_android_app.trim() || null
      } : {}),
      promote_healed_patches: "review"
    };
  }

  if (draft.type === "cloudrun") {
    return {
      provider: draft.cloud_run_provider,
      project_id: draft.cloud_run_project_id || undefined,
      remote_url: draft.cloud_run_remote_url.trim() || draft.base_url.trim() || null,
      browser: draft.cloud_run_browser.trim() || "Chrome",
      os: draft.cloud_run_os.trim() || "Windows",
      ...(includeMobileAppium ? {
        device_name: draft.cloud_run_device_name.trim() || null,
        platform_version: draft.cloud_run_platform_version.trim() || null
      } : {}),
      build_name: draft.cloud_run_build_name.trim() || null,
      session_name: draft.cloud_run_session_name.trim() || null,
      provider_options: {}
    };
  }

  if (draft.type === "ops") {
    return {
      project_id: draft.ops_project_id || undefined,
      events_path: draft.ops_events_path.trim() || "/api/v1/events",
      health_path: draft.ops_health_path.trim() || "/health",
      api_key_header: draft.ops_api_key_header.trim() || "Authorization",
      api_key_prefix: draft.ops_api_key_prefix,
      service_name: draft.ops_service_name.trim() || "hellotest-testengine",
      environment: draft.ops_environment.trim() || "production",
      timeout_ms: Number.parseInt(draft.ops_timeout_ms, 10) || 4000,
      emit_step_events: draft.ops_emit_step_events,
      emit_case_events: draft.ops_emit_case_events,
      emit_suite_events: draft.ops_emit_suite_events,
      emit_run_events: draft.ops_emit_run_events
    };
  }

  return {};
}

function getIntegrationSummary(integration: Integration, definitions: IntegrationTypeDefinition[], includeMobileAppium = false) {
  const config: Record<string, unknown> = integration.config || {};
  const emailDefaults = getIntegrationTypeDefinition("email", definitions)?.defaults || {};

  if (isRovoIntegrationId(integration.id)) {
    return {
      primary: "connected workspace QA Agent conversation",
      secondary: "Availability is checked in the connected workspace · not a direct model call"
    };
  }

  if (["mcp", "http"].includes(integration.type)) return { primary: integration.base_url || "Endpoint not set", secondary: integration.type === "mcp" ? `${Array.isArray(config.tools) ? config.tools.length : 0} enabled tools · current project` : `${Array.isArray(config.methods) ? config.methods.join(", ") : "HTTP"} · current project` };

  if (integration.type === "llm") {
    return {
      primary: integration.model || "Model not set",
      secondary: [integration.is_default ? "Preferred default" : "", integration.base_url || "No base URL configured"].filter(Boolean).join(" · ")
    };
  }

  if (integration.type === "email") {
    const host = typeof config.host === "string" ? config.host : "";
    const port = typeof config.port === "number" ? config.port : typeof config.port === "string" ? config.port : "";

    return {
      primary: typeof config.sender_email === "string" ? config.sender_email : String(emailDefaults.sender_email || ""),
      secondary: host ? `${host}${port ? `:${port}` : ""}` : "SMTP server not set"
    };
  }

  if (integration.type === "google_drive") {
    return {
      primary: typeof config.folder_id === "string" ? config.folder_id : "Folder not set",
      secondary: typeof config.last_sync_summary === "string" ? config.last_sync_summary : "Compressed project artifact backup"
    };
  }

  if (integration.type === "github") {
    const repository =
      typeof config.owner === "string" && typeof config.repo === "string" && config.owner && config.repo
        ? `${config.owner}/${config.repo}`
        : "Repository not set";

    return {
      primary: repository,
      secondary: typeof config.last_sync_summary === "string" ? config.last_sync_summary : "Project automation code sync"
    };
  }

  if (integration.type === "testengine") {
    const activeWebEngine = typeof config.active_web_engine === "string" ? config.active_web_engine : "playwright";
    const pollIntervalMinutes =
      typeof config.queue_poll_interval_minutes === "number"
        ? config.queue_poll_interval_minutes
        : typeof config.queue_poll_interval_minutes === "string"
          ? Number.parseFloat(config.queue_poll_interval_minutes) || 5
          : 5;

    const hellotestApiBaseUrl = typeof config.hellotest_api_base_url === "string" && config.hellotest_api_base_url.trim()
      ? config.hellotest_api_base_url.trim()
      : "";
    const apiWorkers = typeof config.max_api_workers === "number" || typeof config.max_api_workers === "string" ? String(config.max_api_workers) : "10";
    const webWorkers = typeof config.max_web_workers === "number" || typeof config.max_web_workers === "string" ? String(config.max_web_workers) : "5";
    const androidWorkers = typeof config.max_android_workers === "number" || typeof config.max_android_workers === "string" ? String(config.max_android_workers) : "2";

    return {
      primary: integration.base_url || "Engine host not set",
      secondary: `${typeof config.project_id === "string" && config.project_id.trim() ? "project-specific" : "all projects"} · queue pull every ${pollIntervalMinutes} min · caps API ${apiWorkers}/Web ${webWorkers}${includeMobileAppium ? `/Android ${androidWorkers}` : ""} · ${String(activeWebEngine).toUpperCase()} web · video ${String(config.video_mode || "off")}${hellotestApiBaseUrl ? ` · HelloTest API ${hellotestApiBaseUrl}` : ""}`
    };
  }

  if (integration.type === "cloudrun") {
    const provider = typeof config.provider === "string" ? config.provider : "browserstack";
    const browser = typeof config.browser === "string" ? config.browser : "Chrome";
    const os = typeof config.os === "string" ? config.os : "Windows";
    const deviceName = typeof config.device_name === "string" ? config.device_name : "";

    return {
      primary: integration.base_url || (typeof config.remote_url === "string" ? config.remote_url : "Remote hub not set"),
      secondary: `${provider} · ${includeMobileAppium && deviceName ? `${deviceName} · ` : ""}${browser} on ${os}`
    };
  }

  if (integration.type === "ops") {
    return {
      primary: integration.base_url || "Uses active Test Engine host",
      secondary: `${typeof config.project_id === "string" && config.project_id.trim() ? "project-specific" : "all projects"} · ${typeof config.events_path === "string" ? config.events_path : "/api/v1/events"}`
    };
  }

  return {
    primary: typeof config.client_id === "string" ? config.client_id : "Client ID not set",
    secondary: "Used on the login page for Google sign-in"
  };
}

function IntegrationReadOnlyDetails({
  integration,
  definitions,
  includeMobileAppium
}: {
  integration: Integration;
  definitions: IntegrationTypeDefinition[];
  includeMobileAppium: boolean;
}) {
  const summary = getIntegrationSummary(integration, definitions, includeMobileAppium);
  const isRovo = isRovoIntegrationId(integration.id);
  const mobileConfigKeys = new Set(['android_app', 'device_name', 'platform_version', 'max_android_workers']);
  const configEntries = Object.entries(integration.config || {}).filter(([key, value]) =>
    value !== null && value !== undefined && value !== ""
    && (includeMobileAppium || (!key.startsWith('mobile_') && !mobileConfigKeys.has(key)))
  );

  return (
    <div className="detail-stack">
      <div className="empty-state compact integration-helper">
        {isRovo
          ? "This is HelloTest's built-in connected workspace Rovo entry point. Test connection verifies access to the current project’s workflow studio. Model generation is checked on your selected AI provider. This built-in entry is managed by the workspace."
          : "Members can use this active integration from HelloTest workflows. Secrets are masked and connection changes stay with admins."}
      </div>
      <div className="integration-readable-grid">
        <article className="integration-readable-card">
          <span className="integration-readable-label">Name</span>
          <strong className="integration-readable-value">{integration.name}</strong>
        </article>
        <article className="integration-readable-card">
          <span className="integration-readable-label">Type</span>
          <strong className="integration-readable-value">{getIntegrationTypeLabel(integration.type, definitions)}</strong>
        </article>
        <article className="integration-readable-card">
          <span className="integration-readable-label">Status</span>
          <strong className="integration-readable-value">{integration.is_active ? "Active" : "Inactive"}</strong>
        </article>
        <article className="integration-readable-card">
          <span className="integration-readable-label">Summary</span>
          <strong className="integration-readable-value">{summary.primary}</strong>
        </article>
      </div>
      {configEntries.length ? (
        <div className="integration-readable-grid">
          {configEntries.map(([key, value]) => (
            <article className="integration-readable-card" key={key}>
              <span className="integration-readable-label">{key.replace(/_/g, " ")}</span>
              <strong className="integration-readable-value">{String(value)}</strong>
            </article>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export type IntegrationProviderExtension = {
  definition: IntegrationTypeDefinition;
  records: Integration[];
  loading?: boolean;
  error?: string;
  retry?: () => void;
  renderEditor: (options: { integrationId?: string; onSaved: (id: string) => void; onClose: () => void }) => ReactNode;
};
const NO_ADDITIONAL_PROVIDERS: IntegrationProviderExtension[] = [];
export type IntegrationsPageProps = { embedded?: boolean; additionalProviders?: IntegrationProviderExtension[]; initialProvider?: Integration["type"] };
export function IntegrationsPage({ embedded = false, additionalProviders = NO_ADDITIONAL_PROVIDERS, initialProvider }: IntegrationsPageProps = {}) {
  const queryClient = useQueryClient();
  const { session } = useAuth();
  const [projectId] = useCurrentProject();
  const featureFlagsQuery = useFeatureFlags(Boolean(session));
  const canUseMobileAppium = hasPermission(session, "mobile.manage", projectId)
    && areFeatureFlagsEnabled(featureFlagsQuery.data, ["hellotest.mobile.appium"]);
  const { confirmDelete, confirmationDialog } = useDeleteConfirmation();
  const domainMetadataQuery = useDomainMetadata();
  const integrationTypeDefinitions = useMemo(
    () => [...((domainMetadataQuery.data?.integrations?.types || []) as IntegrationTypeDefinition[]).filter((definition) => definition.value !== "jira" && !additionalProviders.some(provider => provider.definition.value === definition.value)), ...additionalProviders.map(provider => provider.definition)],
    [domainMetadataQuery.data, additionalProviders]
  );
  const defaultIntegrationType = (domainMetadataQuery.data?.integrations?.default_type || DEFAULT_INTEGRATION_TYPE) as Integration["type"];
  const emptyDraft = useMemo(
    () => buildEmptyDraft(integrationTypeDefinitions, defaultIntegrationType),
    [defaultIntegrationType, integrationTypeDefinitions]
  );
  const [selectedIntegrationId, setSelectedIntegrationId] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const [integrationCatalogViewMode, setIntegrationCatalogViewMode] = useState<"tile" | "list">(() => readDefaultCatalogViewMode());
  const [selectedIntegrationTypeFilter, setSelectedIntegrationTypeFilter] = useState<IntegrationTypeFilter>(initialProvider ? getIntegrationCategoryKey(initialProvider) : "all");
  const [selectedActionIntegrationIds, setSelectedActionIntegrationIds] = useState<string[]>([]);
  const [integrationSearch, setIntegrationSearch] = useState("");
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"success" | "error">("success");
  const [draft, setDraft] = useState<IntegrationDraft>(emptyDraft);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const integrationsQuery = useQuery({
    queryKey: ["integrations"],
    queryFn: () => api.integrations.list(),
    enabled: Boolean(session)
  });
  const projectsQuery = useQuery({
    queryKey: ["projects"],
    queryFn: api.projects.list,
    enabled: Boolean(session)
  });

  const createIntegration = useMutation({ mutationFn: api.integrations.create });
  const importIntegrations = useMutation({ mutationFn: api.integrations.import });
  const updateIntegration = useMutation({
    mutationFn: ({ id, input }: { id: string; input: Parameters<typeof api.integrations.update>[1] }) =>
      api.integrations.update(id, input)
  });
  const deleteIntegration = useMutation({ mutationFn: api.integrations.delete });

  const integrations = useMemo(
    () => [...asArray(integrationsQuery.data).filter((integration) => !isRovoIntegrationId(integration.id)), ...additionalProviders.flatMap(provider => provider.records)],
    [integrationsQuery.data, additionalProviders]
  );
  const projects = asArray(projectsQuery.data);
  const isIntegrationCatalogLoading = integrationsQuery.isLoading || additionalProviders.some(provider => provider.loading);
  const integrationTypeOptions = useMemo(() => INTEGRATION_CATEGORY_DEFINITIONS.filter(category => category.value !== "workflow" || additionalProviders.length > 0), [additionalProviders]);
  const searchFilteredIntegrations = useMemo(() => {
    const normalizedSearch = integrationSearch.trim().toLowerCase();

    if (!normalizedSearch) {
      return integrations;
    }

    return integrations.filter((integration) => {
      const summary = getIntegrationSummary(integration, integrationTypeDefinitions, canUseMobileAppium);

      return [
        integration.id,
        integration.name,
        integration.type,
        getIntegrationCategoryDefinition(getIntegrationCategoryKey(integration.type))?.label,
        getIntegrationTypeLabel(integration.type, integrationTypeDefinitions),
        integration.base_url,
        integration.model,
        integration.project_key,
        integration.username,
        integration.is_active ? "active" : "inactive",
        summary.primary,
        summary.secondary
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedSearch);
    });
  }, [canUseMobileAppium, integrationSearch, integrationTypeDefinitions, integrations]);
  const integrationTypeSections = useMemo(
    () =>
      integrationTypeOptions.map((definition) => {
        const allTypeIntegrations = integrations.filter((integration) => getIntegrationCategoryKey(integration.type) === definition.value);
        const items = searchFilteredIntegrations.filter((integration) => getIntegrationCategoryKey(integration.type) === definition.value);

        return {
          ...definition,
          activeCount: allTypeIntegrations.filter((integration) => integration.is_active && !isRovoIntegrationId(integration.id)).length,
          items,
          totalCount: allTypeIntegrations.length
        };
      }),
    [integrationTypeOptions, integrations, searchFilteredIntegrations]
  );
  const visibleIntegrationSections = useMemo(
    () =>
      selectedIntegrationTypeFilter === "all"
        ? integrationTypeSections.filter((section) => section.items.length)
        : integrationTypeSections.filter((section) => section.value === selectedIntegrationTypeFilter),
    [integrationTypeSections, selectedIntegrationTypeFilter]
  );
  const filteredIntegrations = useMemo(
    () =>
      selectedIntegrationTypeFilter === "all"
        ? searchFilteredIntegrations
        : searchFilteredIntegrations.filter((integration) => getIntegrationCategoryKey(integration.type) === selectedIntegrationTypeFilter),
    [searchFilteredIntegrations, selectedIntegrationTypeFilter]
  );
  const visibleIntegrationIds = useMemo(
    () => filteredIntegrations.filter((integration) => !isRovoIntegrationId(integration.id)).map((integration) => integration.id),
    [filteredIntegrations]
  );
  const areAllFilteredIntegrationsSelected = visibleIntegrationIds.length > 0 && visibleIntegrationIds.every((id) => selectedActionIntegrationIds.includes(id));
  const integrationListColumns = useMemo<Array<DataTableColumn<Integration>>>(() => [
    {
      key: "name",
      label: "Integration",
      canToggle: false,
      width: 280,
      minWidth: 180,
      sortValue: (integration) => integration.name,
      render: (integration) => {
        const summary = getIntegrationSummary(integration, integrationTypeDefinitions, canUseMobileAppium);

        return (
          <div className="data-table-multiline">
            <strong>{integration.name}</strong>
            <span className="data-table-multiline-line">{summary.primary}</span>
          </div>
        );
      }
    },
    {
      key: "type",
      label: "Provider",
      width: 170,
      minWidth: 128,
      sortValue: (integration) => getIntegrationTypeLabel(integration.type, integrationTypeDefinitions),
      render: (integration) => isRovoIntegrationId(integration.id)
        ? "connected workspace agent"
        : getIntegrationTypeLabel(integration.type, integrationTypeDefinitions)
    },
    {
      key: "status",
      label: "Status",
      width: 120,
      minWidth: 96,
      sortValue: (integration) => isRovoIntegrationId(integration.id) ? "built-in" : integration.is_active ? "active" : "inactive",
      render: (integration) => isRovoIntegrationId(integration.id)
        ? <span className="count-pill">Built-in</span>
        : <StatusBadge value={integration.is_active ? "active" : "inactive"} />
    },
    {
      key: "details",
      label: "Details",
      width: 260,
      minWidth: 160,
      render: (integration) => getIntegrationSummary(integration, integrationTypeDefinitions, canUseMobileAppium).secondary
    }
  ], [canUseMobileAppium, integrationTypeDefinitions]);
  const renderIntegrationTypeSectionHeader = (section: typeof visibleIntegrationSections[number]) => (
    <div className="integration-type-section-header-stack">
      <div className="integration-type-section-header">
        <span className="integration-type-section-icon">{getIntegrationBadgeIcon(section.defaultProvider)}</span>
        <div>
          <strong>{section.label}</strong>
          <span>{section.description || "Configured external system profiles for this integration type."}</span>
        </div>
        <div className="integration-type-section-meta">
          <span className="count-pill">{section.items.length} shown</span>
          <span className="count-pill">{section.totalCount} total</span>
          <span className="count-pill">{section.activeCount} {section.value === "ai" ? "direct active" : "active"}</span>
        </div>
      </div>
    </div>
  );
  const integrationListRowGroups: Array<DataTableRowGroup<Integration>> = visibleIntegrationSections.map((section) => ({
    content: section.items.length ? undefined : (
      <div className="empty-state compact">No {section.label} integrations match the current search.</div>
    ),
    header: renderIntegrationTypeSectionHeader(section),
    key: section.value,
    rows: section.items
  }));
  const selectedIntegration = useMemo(
    () => integrations.find((item) => item.id === selectedIntegrationId) || null,
    [integrations, selectedIntegrationId]
  );
  const activeIntegrationCount = integrations.filter((item) => item.is_active && !isRovoIntegrationId(item.id)).length;
  const selectedProviderExtension = additionalProviders.find(provider => provider.definition.value === (selectedIntegration?.type || draft.type));
  const isSelectedIntegrationRovo = isRovoIntegrationId(selectedIntegration?.id);
  const isAdmin = hasPermission(session, "integration.manage");
  const canTestConnection = hasPermission(session, "integration.manage");
  const isLlm = draft.type === "llm";
  const isEmail = draft.type === "email";
  const isGoogle = draft.type === "google_auth";
  const isGoogleDrive = draft.type === "google_drive";
  const isGithub = draft.type === "github";
  const isTestEngine = draft.type === "testengine" || draft.type === "local-desktop";
  const isCloudRun = draft.type === "cloudrun";
  const isOps = draft.type === "ops";
  const draftCategoryKey = getIntegrationCategoryKey(draft.type);
  const draftProviderOptions = useMemo(
    () => draft.type === "jira" ? [{ value: "jira" as const, label: "Work tracker" }] : getIntegrationProvidersForCategory(draftCategoryKey, integrationTypeDefinitions),
    [draft.type, draftCategoryKey, integrationTypeDefinitions]
  );
  const emailDefaults = getIntegrationTypeDefinition("email", integrationTypeDefinitions)?.defaults || {};
  const llmDefaults = getIntegrationTypeDefinition("llm", integrationTypeDefinitions)?.defaults || {};
  const defaultEmailSender = typeof emailDefaults.sender_email === "string" ? emailDefaults.sender_email : "";
  const defaultEmailSenderName = typeof emailDefaults.sender_name === "string" ? emailDefaults.sender_name : "";
  const defaultLlmBaseUrl = typeof llmDefaults.base_url === "string" ? llmDefaults.base_url : "";
  const derivedSeleniumGridUrl = useMemo(() => {
    if (!draft.base_url.trim()) {
      return "";
    }

    try {
      const parsed = new URL(draft.base_url.trim());
      parsed.port = "4444";
      parsed.pathname = "/wd/hub";
      parsed.search = "";
      parsed.hash = "";
      return parsed.toString();
    } catch {
      return "";
    }
  }, [draft.base_url]);
  const derivedTestEngineLiveViewUrl = useMemo(
    () => buildTestEngineLiveViewUrl(draft.base_url, draft.engine_active_web_engine),
    [draft.base_url, draft.engine_active_web_engine]
  );
  const testEngineHealthUrl = useMemo(
    () => buildReadableIntegrationUrl(draft.base_url, "/health"),
    [draft.base_url]
  );
  const testEngineCapabilitiesUrl = useMemo(
    () => buildReadableIntegrationUrl(draft.base_url, "/api/v1/capabilities"),
    [draft.base_url]
  );
  const availableTestEngineIntegrations = useMemo(
    () => integrations.filter((integration) => integration.type === "testengine" && integration.is_active),
    [integrations]
  );
  const resolvedOpsEngineIntegration = useMemo(() => {
    if (draft.type !== "ops") {
      return null;
    }

    const scopedProjectId = draft.ops_project_id.trim();

    if (scopedProjectId) {
      const projectScoped = availableTestEngineIntegrations.find(
        (integration) => integration.config?.project_id === scopedProjectId
      );

      if (projectScoped) {
        return projectScoped;
      }
    }

    return availableTestEngineIntegrations.find((integration) => !String(integration.config?.project_id || "").trim()) || null;
  }, [availableTestEngineIntegrations, draft.ops_project_id, draft.type]);
  const resolvedOpsEngineHost = resolvedOpsEngineIntegration?.base_url || "";
  const opsHealthUrl = useMemo(
    () => buildReadableIntegrationBrowserUrl(resolvedOpsEngineIntegration, draft.ops_health_path),
    [draft.ops_health_path, resolvedOpsEngineIntegration]
  );
  const opsEventsUrl = useMemo(
    () => buildReadableIntegrationBrowserUrl(resolvedOpsEngineIntegration, draft.ops_events_path),
    [draft.ops_events_path, resolvedOpsEngineIntegration]
  );
  const opsBoardUrl = useMemo(
    () => buildReadableIntegrationBrowserUrl(resolvedOpsEngineIntegration, "/ops-telemetry"),
    [resolvedOpsEngineIntegration]
  );
  const opsEmitSummary = useMemo(
    () =>
      [
        draft.ops_emit_step_events ? "steps" : null,
        draft.ops_emit_case_events ? "cases" : null,
        draft.ops_emit_suite_events ? "suites" : null,
        draft.ops_emit_run_events ? "runs" : null
      ].filter(Boolean).join(", ") || "No execution events enabled",
    [
      draft.ops_emit_case_events,
      draft.ops_emit_run_events,
      draft.ops_emit_step_events,
      draft.ops_emit_suite_events
    ]
  );

  const showSuccess = (text: string) => {
    setMessageTone("success");
    setMessage(text);
  };

  const showError = (error: unknown, fallback: string) => {
    setMessageTone("error");
    setMessage(error instanceof Error ? error.message : fallback);
  };

  useEffect(() => {
    if (isCreating) {
      return;
    }

    if (!selectedIntegrationId) {
      setDraft(emptyDraft);
      return;
    }

    if (selectedIntegration) {
      setDraft(getDraftFromIntegration(selectedIntegration, integrationTypeDefinitions, defaultIntegrationType));
      return;
    }

    // A capability-owned provider may have just saved while its catalog query
    // is still propagating. Keep the selected ID and draft until the row arrives.
  }, [defaultIntegrationType, emptyDraft, integrationTypeDefinitions, isCreating, selectedIntegration, selectedIntegrationId]);

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["integrations"] }),
      queryClient.invalidateQueries({ queryKey: ["knowledge-assistant-integrations"] })
    ]);
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!isCreating && isSelectedIntegrationRovo) {
      showError(new Error("The built-in Rovo QA Agent entry is managed by the connected app and cannot be edited."), "Unable to save integration");
      return;
    }

    try {
      const resolvedApiKey = isCloudRun ? draft.cloud_run_access_key : draft.api_key;
      const resolvedBaseUrl = isCloudRun ? draft.cloud_run_remote_url || draft.base_url : draft.base_url;
      const resolvedUsername = isCloudRun ? draft.cloud_run_username : draft.username;
      const preferredDefault = draft.is_active && draft.llm_is_default;
      const input = {
        type: draft.type,
        name: draft.name.trim(),
        base_url: resolvedBaseUrl.trim() || undefined,
        api_key: resolvedApiKey.trim() && !isMaskedSecretValue(resolvedApiKey) ? resolvedApiKey.trim() : undefined,
        model: draft.model.trim() || undefined,
        project_key: draft.project_key.trim() || undefined,
        username: resolvedUsername.trim() || undefined,
        config: buildIntegrationConfig(draft, integrationTypeDefinitions, canUseMobileAppium),
        is_active: draft.is_active,
        ...(isLlm && (isCreating || preferredDefault !== Boolean(selectedIntegration?.is_default))
          ? { is_default: preferredDefault } : {})
      };

      if (isCreating || !selectedIntegration) {
        const response = await createIntegration.mutateAsync(input);
        setSelectedIntegrationId(response.id);
        setSelectedIntegrationTypeFilter(getIntegrationCategoryKey(input.type));
        setIsCreating(false);
        showSuccess("Integration created.");
      } else {
        await updateIntegration.mutateAsync({
          id: selectedIntegration.id,
          input
        });
        setSelectedIntegrationTypeFilter(getIntegrationCategoryKey(input.type));
        showSuccess("Integration updated.");
      }

      await refresh();
    } catch (error) {
      showError(error, "Unable to save integration");
    }
  };

  const handleDelete = async () => {
    if (isSelectedIntegrationRovo) {
      showError(new Error("The built-in Rovo QA Agent entry cannot be deleted."), "Unable to delete integration");
      return;
    }
    if (!selectedIntegration || !(await confirmDelete({ message: `Delete integration "${selectedIntegration.name}"?` }))) {
      return;
    }

    try {
      await deleteIntegration.mutateAsync(selectedIntegration.id);
      setSelectedIntegrationId("");
      setDraft(emptyDraft);
      setIsCreating(false);
      showSuccess("Integration deleted.");
      await refresh();
    } catch (error) {
      showError(error, "Unable to delete integration");
    }
  };

  const handleExportIntegrations = async () => {
    try {
      const payload = await api.integrations.export();
      const transactionId = payload.transaction_id;
      const exportPayload = {
        version: payload.version,
        exported_at: payload.exported_at,
        integrations: payload.integrations
      };
      const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: "application/json" });
      const url = window.URL.createObjectURL(blob);
      const anchor = document.createElement("a");

      anchor.href = url;
      anchor.download = `hellotest-integrations-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.URL.revokeObjectURL(url);
      showSuccess(`Integrations exported. TestOps recorded the export${transactionId ? ` (${transactionId.slice(0, 8)})` : ""}.`);
    } catch (error) {
      showError(error, "Unable to export integrations");
    }
  };

  const handleImportIntegrationFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";

    if (!file) {
      return;
    }

    try {
      const parsed = JSON.parse(await file.text()) as { integrations?: Integration[] } | Integration[];
      const integrationsToImport = Array.isArray(parsed) ? parsed : parsed.integrations;

      if (!Array.isArray(integrationsToImport)) {
        throw new Error("Import file must contain an integrations array");
      }

      const importableIntegrations = integrationsToImport.filter((integration) => !isRovoIntegrationId(integration.id));
      const skippedBuiltInCount = integrationsToImport.length - importableIntegrations.length;
      if (!importableIntegrations.length) {
        showSuccess(skippedBuiltInCount
          ? "Skipped the built-in Rovo QA Agent entry; connected app provisioning owns it. No integrations were imported."
          : "No integrations were available to import.");
        return;
      }
      const result = await importIntegrations.mutateAsync({ integrations: importableIntegrations });
      const failureCopy = result.failed ? ` ${result.failed} failed.` : "";
      const skippedCopy = skippedBuiltInCount ? ` ${skippedBuiltInCount} built-in Rovo entr${skippedBuiltInCount === 1 ? "y was" : "ies were"} skipped.` : "";
      showSuccess(`Integrations imported in TestOps${result.transaction_id ? ` (${result.transaction_id.slice(0, 8)})` : ""}: ${result.imported} new, ${result.updated} updated.${failureCopy}${skippedCopy}`);
      await refresh();
    } catch (error) {
      showError(error, "Unable to import integrations");
    }
  };

  const openCreateForm = () => {
    const preferredType = initialProvider && getIntegrationCategoryKey(initialProvider) === selectedIntegrationTypeFilter ? initialProvider : getIntegrationCategoryDefinition(selectedIntegrationTypeFilter)?.defaultProvider || defaultIntegrationType;
    setIsCreating(true);
    setSelectedIntegrationId("");
    setDraft(buildEmptyDraft(integrationTypeDefinitions, preferredType));
  };

  const closeIntegrationWorkspace = () => {
    setSelectedIntegrationId("");
    setIsCreating(false);
    setDraft(emptyDraft);
  };

  const handleSelectIntegrationType = (nextType: IntegrationTypeFilter) => {
    setSelectedIntegrationTypeFilter(nextType);
    setSelectedActionIntegrationIds([]);

    if (nextType !== "all" && selectedIntegration && getIntegrationCategoryKey(selectedIntegration.type) !== nextType) {
      setSelectedIntegrationId("");
      setIsCreating(false);
      setDraft(emptyDraft);
    }
  };

  const testDraftInput = buildIntegrationConnectionInput({
    type: draft.type,
    base_url: (isCloudRun ? draft.cloud_run_remote_url || draft.base_url : draft.base_url).trim(),
    api_key: (isCloudRun ? draft.cloud_run_access_key : draft.api_key).trim(),
    model: draft.model.trim(),
    username: (isCloudRun ? draft.cloud_run_username : draft.username).trim(),
    project_key: draft.project_key.trim(),
    config: buildIntegrationConfig(draft, integrationTypeDefinitions, canUseMobileAppium)
  }, !isCreating && selectedIntegration ? selectedIntegration : undefined);
  const selectedConnectionProfile = selectedActionIntegrationIds.length === 1
    ? integrations.find(integration => integration.id === selectedActionIntegrationIds[0]) : null;

  const integrationActions = isAdmin ? (
    <div className="integration-header-actions">
      <input
        accept="application/json,.json"
        className="visually-hidden"
        onChange={(event) => void handleImportIntegrationFile(event)}
        ref={importInputRef}
        type="file"
      />
      <button className="ghost-button" disabled={!integrations.length} onClick={() => void handleExportIntegrations()} type="button">
        <ExportIcon />
        Export
      </button>
      <button className="ghost-button" disabled={importIntegrations.isPending} onClick={() => importInputRef.current?.click()} type="button">
        <ImportIcon />
        Import
      </button>
      <button
        className="primary-button"
        onClick={openCreateForm}
        type="button"
      >
        <PlugIcon />
        New Integration
      </button>
    </div>
  ) : null;

  const renderIntegrationTile = (integration: Integration) => {
    const summary = getIntegrationSummary(integration, integrationTypeDefinitions, canUseMobileAppium);
    const isRovo = isRovoIntegrationId(integration.id);

    return (
      <button
        key={integration.id}
        className={selectedIntegrationId === integration.id ? "record-card tile-card is-active" : "record-card tile-card"}
        onClick={() => {
          setSelectedIntegrationId(integration.id);
          setDraft(getDraftFromIntegration(integration, integrationTypeDefinitions, defaultIntegrationType));
          setIsCreating(false);
        }}
        type="button"
      >
        <div className="tile-card-main">
          {!isRovo ? <div className="tile-card-select-row" onClick={(event) => event.stopPropagation()}>
            <label className="checkbox-field">
              <input
                aria-label={`Select ${integration.name}`}
                checked={selectedActionIntegrationIds.includes(integration.id)}
                onChange={() =>
                  setSelectedActionIntegrationIds((current) =>
                    current.includes(integration.id)
                      ? current.filter((id) => id !== integration.id)
                      : [...current, integration.id]
                  )
                }
                type="checkbox"
              />
              <span className="sr-only">Select integration</span>
            </label>
          </div> : <div className="tile-card-select-row"><span className="count-pill">Built-in</span></div>}
          <div className="tile-card-header">
            <span className="integration-type-badge">{getIntegrationBadgeIcon(integration.type)}</span>
            <div className="tile-card-title-group">
              <strong>{integration.name}</strong>
              <span className="tile-card-kicker">{isRovo ? "connected workspace agent conversation" : getIntegrationTypeLabel(integration.type, integrationTypeDefinitions)}</span>
            </div>
            <TileCardStatusIndicator title={isRovo ? "Built-in" : integration.is_active ? "Active" : "Inactive"} tone={isRovo ? "neutral" : integration.is_active ? "success" : "neutral"} />
          </div>
          <p className="tile-card-description">{summary.primary}</p>
          <div className="integration-card-footer">
            {isRovo ? <span className="count-pill">Conversation</span> : <StatusBadge value={integration.is_active ? "active" : "inactive"} />}
            <span className="count-pill">{summary.secondary}</span>
          </div>
        </div>
      </button>
    );
  };

  const providerSelectors = (
                <div className="record-grid">
                  <FormField label="Integration type">
                    <select
                      value={draftCategoryKey}
                      disabled={Boolean(selectedIntegration)}
                      onChange={(event) => {
                        const nextCategory = event.target.value as IntegrationCategoryKey;
                        const nextType = getIntegrationCategoryDefinition(nextCategory)?.defaultProvider || getIntegrationProvidersForCategory(nextCategory, integrationTypeDefinitions)[0]?.value || DEFAULT_INTEGRATION_TYPE;
                        setSelectedIntegrationTypeFilter(nextCategory);
                        setDraft((current) =>
                          applyDraftDefaultsForType(nextType, current, integrationTypeDefinitions)
                        );
                      }}
                    >
                      {integrationTypeOptions.map((definition) => (
                        <option key={definition.value} value={definition.value}>{definition.label}</option>
                      ))}
                    </select>
                  </FormField>

                  <FormField label="Provider">
                    <select
                      value={draft.type}
                      disabled={Boolean(selectedIntegration)}
                      onChange={(event) => {
                        const nextType = event.target.value as Integration["type"];
                        setSelectedIntegrationTypeFilter(getIntegrationCategoryKey(nextType));
                        setDraft((current) =>
                          applyDraftDefaultsForType(nextType, current, integrationTypeDefinitions)
                        );
                      }}
                    >
                      {draftProviderOptions.map((definition) => (
                        <option key={definition.value} value={definition.value}>{definition.label}</option>
                      ))}
                    </select>
                  </FormField>
                </div>
  );

  return (
    <div className={embedded ? "admin-embedded-page integrations-admin-page" : "page-content"}>
      {confirmationDialog}
      <ToastMessage message={message} onDismiss={() => setMessage("")} tone={messageTone === "error" ? "error" : "success"} />

      {!embedded ? (
        <PageHeader
          eyebrow="Administration"
          title="Integrations"
          description="Manage the external systems HelloTest uses for AI generation, connected workspace sync, Test Engine run handoff, OPS telemetry, backup automation, Google sign-in, and email verification delivery."
          meta={[
            { label: "Configured", value: integrations.length },
            { label: "Active", value: activeIntegrationCount },
            { label: "Selected type", value: selectedIntegrationTypeFilter === "all" ? "All types" : getIntegrationCategoryDefinition(selectedIntegrationTypeFilter)?.label || "None" }
          ]}
        />
      ) : null}

      {additionalProviders.filter(provider => provider.error).map(provider => <p role="alert" key={provider.definition.value}>{provider.error} <button type="button" onClick={provider.retry}>Retry connections</button></p>)}
      <WorkspaceMasterDetail
          browseView={(
            <Panel
              title="Integrations"
	              titleVariant="eyebrow"
	              subtitle="Review configured connections grouped by integration type, then open one profile into a focused editor."
	            >
	              <div className="design-list-toolbar catalog-command-toolbar integration-catalog-toolbar">
	                <div className="catalog-toolbar-discovery" aria-label="Integration views, search, and selection">
	                  <CatalogViewToggle onChange={setIntegrationCatalogViewMode} value={integrationCatalogViewMode} />
	                  <CatalogSearchFilter
	                  activeFilterCount={(integrationSearch.trim() ? 1 : 0) + (selectedIntegrationTypeFilter !== "all" ? 1 : 0)}
	                  ariaLabel="Search integrations"
	                  onChange={setIntegrationSearch}
	                  placeholder="Search integrations"
	                  subtitle="Search by name, provider type, status, URL, model, project key, or user."
	                  title="Integration filters"
	                  type="search"
	                  value={integrationSearch}
	                >
	                  <div className="catalog-filter-grid">
	                    <div className="integration-filter-type-list" role="tablist" aria-label="Integration type sections">
	                      <button
	                        aria-selected={selectedIntegrationTypeFilter === "all"}
	                        className={selectedIntegrationTypeFilter === "all" ? "is-active" : ""}
	                        onClick={() => handleSelectIntegrationType("all")}
	                        role="tab"
	                        type="button"
	                      >
	                        <span className="integration-filter-type-icon"><PlugIcon /></span>
	                        <span>
	                          <strong>All types</strong>
	                          <small>{integrations.length} configured · {activeIntegrationCount} active</small>
	                        </span>
	                      </button>
	                      {integrationTypeOptions.map((definition) => {
	                        const section = integrationTypeSections.find((item) => item.value === definition.value);
	                        const totalCount = section?.totalCount || 0;
	                        const activeCount = section?.activeCount || 0;

	                        return (
	                          <button
	                            aria-selected={selectedIntegrationTypeFilter === definition.value}
	                            className={selectedIntegrationTypeFilter === definition.value ? "is-active" : ""}
	                            key={definition.value}
	                            onClick={() => handleSelectIntegrationType(definition.value)}
	                            role="tab"
	                            type="button"
	                          >
	                            <span className="integration-filter-type-icon">{getIntegrationBadgeIcon(definition.defaultProvider)}</span>
	                            <span>
	                              <strong>{definition.label}</strong>
	                              <small>{totalCount} configured · {activeCount} active</small>
	                            </span>
	                          </button>
	                        );
	                      })}
	                    </div>
	                    <div className="catalog-filter-actions">
	                      <button
	                        className="ghost-button"
	                        disabled={!integrationSearch.trim() && selectedIntegrationTypeFilter === "all"}
	                        onClick={() => {
	                          setIntegrationSearch("");
	                          handleSelectIntegrationType("all");
	                        }}
	                        type="button"
	                      >
	                        Clear filters
	                      </button>
	                    </div>
	                  </div>
                  </CatalogSearchFilter>
                  <CatalogSelectionControls
                    allSelected={areAllFilteredIntegrationsSelected}
                    canSelectAll={Boolean(visibleIntegrationIds.length)}
                    onClear={() => setSelectedActionIntegrationIds([])}
                    onSelectAll={() => setSelectedActionIntegrationIds((current) => Array.from(new Set([...current, ...visibleIntegrationIds])))}
                    selectedCount={selectedActionIntegrationIds.length}
                  />
                </div>
                {integrationActions ? <div className="catalog-toolbar-actions" aria-label="Integration actions">{integrationActions}</div> : null}
              </div>
              {canTestConnection && selectedConnectionProfile && !additionalProviders.some(provider => provider.definition.value === selectedConnectionProfile.type) && !isRovoIntegrationId(selectedConnectionProfile.id) ? <IntegrationConnectionTest input={{ integration_id: selectedConnectionProfile.id, type: selectedConnectionProfile.type }} scopeKey={`${projectId}:catalog:${selectedConnectionProfile.id}`} name={selectedConnectionProfile.name} saved /> : null}
              {isIntegrationCatalogLoading ? <TileCardSkeletonGrid label="Loading integrations" /> : null}
              {!isIntegrationCatalogLoading && visibleIntegrationSections.length && integrationCatalogViewMode === "tile" ? (
                <div className="integration-type-section-stack">
                  {visibleIntegrationSections.map((section) => (
                    <section className="integration-type-section" key={section.value}>
                      {renderIntegrationTypeSectionHeader(section)}

                      {section.items.length ? (
                        <div className="tile-browser-grid integration-type-grid">
                          {section.items.map((integration) => renderIntegrationTile(integration))}
                        </div>
                      ) : null}

                      {!section.items.length ? (
                        <div className="empty-state compact">No {section.label} integrations match the current search.</div>
                      ) : null}
                    </section>
                  ))}
                </div>
              ) : null}
              {!isIntegrationCatalogLoading && visibleIntegrationSections.length && integrationCatalogViewMode === "list" ? (
                <div className="integration-type-section-stack">
                  <DataTable
                    columns={integrationListColumns}
                    enableColumnResize
                    enableHeaderColumnReorder
                    emptyMessage="No integrations match the current search."
                    getRowClassName={(integration) => (selectedIntegrationId === integration.id ? "is-active-row" : "")}
                    getRowKey={(integration) => integration.id}
                    hideToolbarCopy
                    onRowClick={(integration) => {
                      setSelectedIntegrationId(integration.id);
                      setDraft(getDraftFromIntegration(integration, integrationTypeDefinitions, defaultIntegrationType));
                      setIsCreating(false);
                    }}
                    rowGroups={integrationListRowGroups}
                    rows={[]}
                    storageKey="hellotest:integrations:list-columns:v2"
                  />
                </div>
              ) : null}
              {!isIntegrationCatalogLoading && !integrations.length ? <div className="empty-state compact">No integrations configured yet.</div> : null}
              {!isIntegrationCatalogLoading && integrations.length > 0 && !visibleIntegrationSections.length && !filteredIntegrations.length ? <div className="empty-state compact">No integrations match the current search.</div> : null}
            </Panel>
          )}
          detailView={(
            <Panel
              actions={<WorkspaceBackButton label="Back to integration tiles" onClick={closeIntegrationWorkspace} />}
              title={isCreating ? "New integration" : selectedIntegration ? "Integration details" : "Integration editor"}
              subtitle="Store the credentials and provider settings HelloTest needs to call external systems and power secure authentication flows."
            >
              {(isCreating || selectedIntegration) && isAdmin && selectedProviderExtension && providerSelectors}
              {(isCreating || selectedIntegration) && selectedProviderExtension ? selectedProviderExtension.renderEditor({ integrationId: selectedIntegration?.id, onSaved: id => { setSelectedIntegrationId(id); setIsCreating(false); showSuccess("Integration saved."); }, onClose: closeIntegrationWorkspace }) : selectedIntegration && (!isAdmin || isSelectedIntegrationRovo) ? (
                <>
                  <IntegrationReadOnlyDetails definitions={integrationTypeDefinitions} includeMobileAppium={canUseMobileAppium} integration={selectedIntegration} />
                  {canTestConnection && !isSelectedIntegrationRovo ? <IntegrationConnectionTest input={{ integration_id: selectedIntegration.id, type: selectedIntegration.type }} name={selectedIntegration.name} scopeKey={`${projectId}:${selectedIntegration.id}`} saved /> : null}
                </>
              ) : isCreating || selectedIntegration ? (
                <form className="form-grid" onSubmit={(event) => void handleSave(event)}>
                {providerSelectors}


                <div className="record-grid">
                  <FormField label="Name">
                    <input required value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
                  </FormField>
                </div>

                {draft.type === "jira" ? <div className="record-grid">
                  <FormField label="Work-tracker API base URL"><input value={draft.base_url} onChange={event => setDraft(current => ({ ...current, base_url: event.target.value }))} /></FormField>
                  <FormField label="Username or account email"><input value={draft.username} onChange={event => setDraft(current => ({ ...current, username: event.target.value }))} /></FormField>
                  <FormField label="API token"><input type="password" autoComplete="new-password" value={draft.api_key} onChange={event => setDraft(current => ({ ...current, api_key: event.target.value }))} /></FormField>
                  <FormField label="Project key"><input value={draft.project_key} onChange={event => setDraft(current => ({ ...current, project_key: event.target.value }))} /></FormField>
                </div> : null}

                {isLlm ? (
                  <>
                    <div className="record-grid">
                      <FormField label="Base URL">
                        <input
                          placeholder={defaultLlmBaseUrl || "https://api.openai.com/v1"}
                          value={draft.base_url}
                          onChange={(event) => setDraft((current) => ({ ...current, base_url: event.target.value }))}
                        />
                      </FormField>

                      <FormField label="Model">
                        <input
                          placeholder="gpt-5.4-mini"
                          value={draft.model}
                          onChange={(event) => setDraft((current) => ({ ...current, model: event.target.value }))}
                        />
                      </FormField>
                    </div>

                    <div className="record-grid">
                      <FormField label="API Key">
                        <input type="password" value={draft.api_key} onChange={(event) => setDraft((current) => ({ ...current, api_key: event.target.value }))} />
                      </FormField>
                    </div>

                    <label className="checkbox-field">
                      <input type="checkbox" checked={draft.is_active && draft.llm_is_default} disabled={!draft.is_active}
                        onChange={(event) => setDraft((current) => ({ ...current, llm_is_default: event.target.checked }))} />
                      <span>Preferred default LLM</span>
                    </label>

                    <div className="empty-state compact integration-helper">
                      Knowledge retrieval reuses this LLM model, Base URL, and API key. If the provider does not expose a compatible embeddings endpoint, HelloTest gracefully falls back to local and keyword retrieval.
                    </div>
                  </>
                ) : null}

                {isEmail ? (
                  <>
                    <div className="empty-state compact integration-helper">
                      HelloTest sends signup and forgot-password verification codes through this SMTP profile. Set the sender email to <strong>{defaultEmailSender || "your sender mailbox"}</strong> when that mailbox is configured on your mail provider.
                    </div>

                    <div className="record-grid">
                      <FormField label="SMTP Host">
                        <input
                          placeholder="smtp.zoho.in"
                          value={draft.smtp_host}
                          onChange={(event) => setDraft((current) => ({ ...current, smtp_host: event.target.value }))}
                        />
                      </FormField>

                      <FormField label="SMTP Port">
                        <input
                          inputMode="numeric"
                          placeholder="587"
                          value={draft.smtp_port}
                          onChange={(event) => setDraft((current) => ({ ...current, smtp_port: event.target.value }))}
                        />
                      </FormField>
                    </div>

                    <div className="record-grid">
                      <FormField label="SMTP Username / Email">
                        <input
                          placeholder={defaultEmailSender}
                          value={draft.username}
                          onChange={(event) => setDraft((current) => ({ ...current, username: event.target.value }))}
                        />
                      </FormField>

                      <FormField label="SMTP Password">
                        <input
                          type="password"
                          value={draft.smtp_password}
                          onChange={(event) => setDraft((current) => ({ ...current, smtp_password: event.target.value }))}
                        />
                      </FormField>
                    </div>

                    <div className="record-grid">
                      <FormField label="Sender Email">
                        <input
                          placeholder={defaultEmailSender}
                          value={draft.sender_email}
                          onChange={(event) => setDraft((current) => ({ ...current, sender_email: event.target.value }))}
                        />
                      </FormField>

                      <FormField label="Sender Name">
                        <input
                          placeholder={defaultEmailSenderName}
                          value={draft.sender_name}
                          onChange={(event) => setDraft((current) => ({ ...current, sender_name: event.target.value }))}
                        />
                      </FormField>
                    </div>

                    <label className="checkbox-field">
                      <input
                        checked={draft.smtp_secure}
                        onChange={(event) => setDraft((current) => ({ ...current, smtp_secure: event.target.checked }))}
                        type="checkbox"
                      />
                      <span>Use secure SMTP connection</span>
                    </label>
                  </>
                ) : null}

                {isGoogle ? (
                  <>
                    <div className="empty-state compact integration-helper">
                      Add the Google OAuth web client ID that should power the sign-in button on the HelloTest login page.
                    </div>

                    <div className="record-grid">
                      <FormField label="Google Client ID">
                        <input
                          placeholder="1234567890-abcdef.apps.googleusercontent.com"
                          value={draft.google_client_id}
                          onChange={(event) => setDraft((current) => ({ ...current, google_client_id: event.target.value }))}
                        />
                      </FormField>
                    </div>
                  </>
                ) : null}

                {(isGoogleDrive || isGithub) ? (
                  <>
                    <div className="empty-state compact integration-helper">
                      {isGoogleDrive
                        ? "Store a Google access token and Drive folder so HelloTest can upload a compressed project artifact with story and test case exports."
                        : "Store a GitHub access token and target repository so HelloTest can sync test-case-linked automation code and manifests asynchronously."}
                    </div>

                    <div className="record-grid">
                      <FormField label="Project">
                        <select
                          value={draft.sync_project_id}
                          onChange={(event) => setDraft((current) => ({ ...current, sync_project_id: event.target.value }))}
                        >
                          <option value="">Select a project</option>
                          {projects.map((project) => (
                            <option key={project.id} value={project.id}>{project.name}</option>
                          ))}
                        </select>
                      </FormField>

                      <FormField label="Schedule">
                        <select
                          value={draft.sync_schedule_mode}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              sync_schedule_mode: event.target.value as IntegrationDraft["sync_schedule_mode"]
                            }))
                          }
                        >
                          <option value="manual">Manual only</option>
                          <option value="hourly">Hourly</option>
                          <option value="daily">Daily</option>
                          <option value="weekly">Weekly</option>
                        </select>
                      </FormField>
                    </div>

                    <div className="record-grid">
                      <FormField label={isGoogleDrive ? "Google Access Token" : "GitHub Access Token"}>
                        <input
                          type="password"
                          value={draft.api_key}
                          onChange={(event) => setDraft((current) => ({ ...current, api_key: event.target.value }))}
                        />
                      </FormField>

                      {isGoogleDrive ? (
                        <FormField label="Drive Folder ID">
                          <input
                            placeholder="1AbCdEfGh..."
                            value={draft.google_drive_folder_id}
                            onChange={(event) => setDraft((current) => ({ ...current, google_drive_folder_id: event.target.value }))}
                          />
                        </FormField>
                      ) : (
                        <FormField label="GitHub API Base URL">
                          <input
                            placeholder="https://api.github.com"
                            value={draft.base_url}
                            onChange={(event) => setDraft((current) => ({ ...current, base_url: event.target.value }))}
                          />
                        </FormField>
                      )}
                    </div>

                    {isGithub ? (
                      <>
                        <div className="record-grid">
                          <FormField label="Repository Owner">
                            <input
                              placeholder="your-org"
                              value={draft.github_owner}
                              onChange={(event) => setDraft((current) => ({ ...current, github_owner: event.target.value }))}
                            />
                          </FormField>

                          <FormField label="Repository Name">
                            <input
                              placeholder="qa-automation"
                              value={draft.github_repo}
                              onChange={(event) => setDraft((current) => ({ ...current, github_repo: event.target.value }))}
                            />
                          </FormField>
                        </div>

                        <div className="record-grid">
                          <FormField label="Branch">
                            <input
                              placeholder="main"
                              value={draft.github_branch}
                              onChange={(event) => setDraft((current) => ({ ...current, github_branch: event.target.value }))}
                            />
                          </FormField>

                          <FormField label="Directory">
                            <input
                              placeholder="hellotest-sync"
                              value={draft.github_directory}
                              onChange={(event) => setDraft((current) => ({ ...current, github_directory: event.target.value }))}
                            />
                          </FormField>
                        </div>
                      </>
                    ) : null}
	                  </>
	                ) : null}
	
	                {isCloudRun ? (
	                  <>
	                    <div className="empty-state compact integration-helper">
	                      {canUseMobileAppium
	                        ? "Store cloud browser and device provider credentials independently from project records."
	                        : "Store cloud browser provider credentials independently from project records."} These settings remain in Admin Space and can be reused across runs.
	                    </div>

	                    <div className="record-grid">
	                      <FormField label="Provider">
	                        <select
	                          value={draft.cloud_run_provider}
	                          onChange={(event) => setDraft((current) => ({ ...current, cloud_run_provider: event.target.value as IntegrationDraft["cloud_run_provider"] }))}
	                        >
	                          <option value="browserstack">BrowserStack</option>
	                          <option value="lambdatest">LambdaTest</option>
	                          <option value="saucelabs">Sauce Labs</option>
	                          <option value="crossbrowser">CrossBrowser</option>
	                          <option value="other">Other</option>
	                        </select>
	                      </FormField>

	                      <FormField label="Project Scope">
	                        <select
	                          value={draft.cloud_run_project_id}
	                          onChange={(event) => setDraft((current) => ({ ...current, cloud_run_project_id: event.target.value }))}
	                        >
	                          <option value="">All projects (default)</option>
	                          {projects.map((project) => (
	                            <option key={project.id} value={project.id}>{project.name}</option>
	                          ))}
	                        </select>
	                      </FormField>
	                    </div>

	                    <div className="record-grid">
	                      <FormField label="Remote Hub URL">
	                        <input
	                          placeholder="https://hub.browserstack.com/wd/hub"
	                          value={draft.cloud_run_remote_url}
	                          onChange={(event) => {
	                            const remoteUrl = event.target.value;
	                            setDraft((current) => ({ ...current, cloud_run_remote_url: remoteUrl, base_url: remoteUrl }));
	                          }}
	                        />
	                      </FormField>

	                      <FormField label="Username">
	                        <input
	                          value={draft.cloud_run_username}
	                          onChange={(event) => setDraft((current) => ({ ...current, cloud_run_username: event.target.value }))}
	                        />
	                      </FormField>

	                      <FormField label="Access Key">
	                        <input
	                          type="password"
	                          value={draft.cloud_run_access_key}
	                          onChange={(event) => setDraft((current) => ({ ...current, cloud_run_access_key: event.target.value }))}
	                        />
	                      </FormField>
	                    </div>

	                    <div className="record-grid">
	                      <FormField label="Browser">
	                        <input
	                          placeholder="Chrome"
	                          value={draft.cloud_run_browser}
	                          onChange={(event) => setDraft((current) => ({ ...current, cloud_run_browser: event.target.value }))}
	                        />
	                      </FormField>

	                      <FormField label="OS">
	                        <input
	                          placeholder="Windows"
	                          value={draft.cloud_run_os}
	                          onChange={(event) => setDraft((current) => ({ ...current, cloud_run_os: event.target.value }))}
	                        />
	                      </FormField>
	                    </div>

	                    {canUseMobileAppium ? (
	                      <div className="record-grid">
	                        <FormField label="Device name">
	                          <input
	                            placeholder="Pixel 8 or iPhone 15"
	                            value={draft.cloud_run_device_name}
	                            onChange={(event) => setDraft((current) => ({ ...current, cloud_run_device_name: event.target.value }))}
	                          />
	                        </FormField>

	                        <FormField label="Platform version">
	                          <input
	                            placeholder="14"
	                            value={draft.cloud_run_platform_version}
	                            onChange={(event) => setDraft((current) => ({ ...current, cloud_run_platform_version: event.target.value }))}
	                          />
	                        </FormField>
	                      </div>
	                    ) : null}

	                    <div className="record-grid">
	                      <FormField label="Build name">
	                        <input
	                          placeholder="HelloTest regression"
	                          value={draft.cloud_run_build_name}
	                          onChange={(event) => setDraft((current) => ({ ...current, cloud_run_build_name: event.target.value }))}
	                        />
	                      </FormField>

	                      <FormField label="Session name">
	                        <input
	                          placeholder="Manual or automated run"
	                          value={draft.cloud_run_session_name}
	                          onChange={(event) => setDraft((current) => ({ ...current, cloud_run_session_name: event.target.value }))}
	                        />
	                      </FormField>
	                    </div>
	                  </>
	                ) : null}

	                {isTestEngine ? (
	                  <>
                    <div className="empty-state compact integration-helper">
                      HelloTest remains the only run UI. Configure the Test Engine host and active web engine here. HelloTest derives the queue, pull-based execution flow, and provider-aware runtime defaults automatically, so you no longer need to manage callback URLs, signing secrets, or engine tokens from this screen.
                    </div>

                    <div className="record-grid">
                      <FormField label="Project Scope">
                        <select
                          value={draft.engine_project_id}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_project_id: event.target.value }))}
                        >
                          <option value="">All projects (default)</option>
                          {projects.map((project) => (
                            <option key={project.id} value={project.id}>{project.name}</option>
                          ))}
                        </select>
                      </FormField>

                      <FormField label="Engine Host URL">
                        <input
                          placeholder="https://testengine.company.internal"
                          value={draft.base_url}
                          onChange={(event) => {
                            const baseUrl = event.target.value;
                            setDraft((current) => ({
                              ...current,
                              base_url: baseUrl,
                              engine_live_view_url: isAutoDerivedLiveViewUrl(current.engine_live_view_url)
                                ? buildTestEngineLiveViewUrl(baseUrl, current.engine_active_web_engine)
                                : current.engine_live_view_url
                            }));
                          }}
                        />
                      </FormField>

                      <FormField label="HelloTest API Base URL">
                        <input
                          placeholder="https://hellotest.company.internal/api"
                          value={draft.engine_hellotest_api_base_url}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_hellotest_api_base_url: event.target.value }))}
                        />
                      </FormField>
                    </div>

                    <div className="record-grid">
                      <FormField label="Queue Poll Interval (min)">
                        <input
                          inputMode="decimal"
                          min="0.5"
                          placeholder="0.5"
                          step="0.5"
                          type="number"
                          value={draft.engine_queue_poll_interval_minutes}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_queue_poll_interval_minutes: event.target.value }))}
                        />
                      </FormField>

                      <div className="empty-state compact integration-helper">
                        {canUseMobileAppium
                          ? "The standalone Test Engine uses this cadence when split API, Web, and Android workers pull queued automation jobs from HelloTest."
                          : "The standalone Test Engine uses this cadence when API and Web workers pull queued automation jobs from HelloTest."} Set the engine container's HELLOTEST_API_BASE_URL to the HelloTest API URL above, or to the public HelloTest URL when /api proxying is available.
                      </div>
                    </div>

                    <div className="record-grid">
                      <FormField label="Max API Workers">
                        <input
                          inputMode="numeric"
                          placeholder="10"
                          value={draft.engine_max_api_workers}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_max_api_workers: event.target.value }))}
                        />
                      </FormField>
                      <FormField label="Max Web Workers">
                        <input
                          inputMode="numeric"
                          placeholder="5"
                          value={draft.engine_max_web_workers}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_max_web_workers: event.target.value }))}
                        />
                      </FormField>
                      {canUseMobileAppium ? (
                        <FormField label="Max Android Workers">
                          <input
                            inputMode="numeric"
                            placeholder="2"
                            value={draft.engine_max_android_workers}
                            onChange={(event) => setDraft((current) => ({ ...current, engine_max_android_workers: event.target.value }))}
                          />
                        </FormField>
                      ) : null}
                    </div>

                    <div className="record-grid">
                      <FormField label="Run Timeout (sec)">
                        <input
                          inputMode="numeric"
                          placeholder="1800"
                          value={draft.engine_run_timeout_seconds}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_run_timeout_seconds: event.target.value }))}
                        />
                      </FormField>
                      <FormField label="Navigation Wait (ms)">
                        <input
                          inputMode="numeric"
                          placeholder="30000"
                          value={draft.engine_navigation_timeout_ms}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_navigation_timeout_ms: event.target.value }))}
                        />
                      </FormField>
                      <FormField label="Action Wait (ms)">
                        <input
                          inputMode="numeric"
                          placeholder="5000"
                          value={draft.engine_action_timeout_ms}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_action_timeout_ms: event.target.value }))}
                        />
                      </FormField>
                    </div>

                    <div className="record-grid">
                      <FormField label="Assertion Wait (ms)">
                        <input
                          inputMode="numeric"
                          placeholder="10000"
                          value={draft.engine_assertion_timeout_ms}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_assertion_timeout_ms: event.target.value }))}
                        />
                      </FormField>
                      <FormField label="Recovery Wait (ms)">
                        <input
                          inputMode="numeric"
                          placeholder="750"
                          value={draft.engine_recovery_wait_ms}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_recovery_wait_ms: event.target.value }))}
                        />
                      </FormField>
                      <div className="empty-state compact integration-helper">
                        Automatic DOM and application request probes record readiness in the step trace. A probe timeout lets the action continue. Actions, explicit waits, and assertions use their own timeouts.
                      </div>
                    </div>

                    <div className="record-grid">
                      <FormField label="DOM Ready Probe (ms)">
                        <input inputMode="numeric" min="0" placeholder="5000" value={draft.engine_domcontentloaded_wait_ms}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_domcontentloaded_wait_ms: event.target.value }))} />
                      </FormField>
                      <FormField label="Application Request Probe (ms)">
                        <input inputMode="numeric" min="0" placeholder="1500" value={draft.engine_network_idle_wait_ms}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_network_idle_wait_ms: event.target.value }))} />
                      </FormField>
                      <div className="empty-state compact integration-helper">Set either value to 0 to disable that probe. Playwright briefly checks fresh document, fetch, and XHR requests after navigation and before interactions.</div>
                    </div>

                    <div className="record-grid">
                      <FormField label="Trace Mode">
                        <select
                          value={draft.engine_trace_mode}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_trace_mode: event.target.value as IntegrationDraft["engine_trace_mode"] }))}
                        >
                          <option value="off">Off</option>
                          <option value="on">On</option>
                          <option value="on-first-retry">On first retry</option>
                          <option value="retain-on-failure">Retain on failure</option>
                        </select>
                      </FormField>
                      <FormField label="Record Video">
                        <select
                          value={draft.engine_video_mode}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_video_mode: event.target.value as IntegrationDraft["engine_video_mode"] }))}
                        >
                          <option value="off">Off</option>
                          <option value="on">On</option>
                          <option value="retain-on-failure">Retain on failure</option>
                        </select>
                      </FormField>
                      <FormField label="Max Video Attachment (MB)">
                        <input
                          inputMode="numeric"
                          placeholder="25"
                          value={draft.engine_max_video_attachment_mb}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_max_video_attachment_mb: event.target.value }))}
                        />
                      </FormField>
                    </div>

                    <div className="record-grid">
                      <FormField label="Step Screenshots">
                        <select value={draft.engine_screenshot_mode} onChange={(event) => setDraft((current) => ({ ...current, engine_screenshot_mode: event.target.value as IntegrationDraft["engine_screenshot_mode"] }))}>
                          <option value="off">Off</option><option value="all">All steps</option><option value="passed">Passed steps</option><option value="failed">Failed steps</option>
                        </select>
                      </FormField>
                      <div className="empty-state compact integration-helper">This policy applies to local and queued Test Engine runs. A section can explicitly request a failure screenshot.</div>
                    </div>

                    <div className="record-grid">
                      <FormField label="Artifact Retention (days)">
                        <input
                          inputMode="numeric"
                          placeholder="14"
                          value={draft.engine_artifact_retention_days}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_artifact_retention_days: event.target.value }))}
                        />
                      </FormField>
                      <label className="checkbox-field">
                        <input
                          checked={draft.engine_capture_console}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_capture_console: event.target.checked }))}
                          type="checkbox"
                        />
                        <span>Capture console output</span>
                      </label>
                      <label className="checkbox-field">
                        <input
                          checked={draft.engine_capture_network}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_capture_network: event.target.checked }))}
                          type="checkbox"
                        />
                        <span>Capture network events</span>
                      </label>
                    </div>

                    <div className="record-grid">
                      <FormField label="Active Web Engine">
                        <select
                          value={draft.engine_active_web_engine}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              engine_active_web_engine: event.target.value as IntegrationDraft["engine_active_web_engine"],
                              engine_live_view_url: buildTestEngineLiveViewUrl(
                                current.base_url,
                                event.target.value as IntegrationDraft["engine_active_web_engine"]
                              )
                            }))
                          }
                        >
                          <option value="playwright">Playwright</option>
                          <option value="selenium">Selenium Grid</option>
                        </select>
                      </FormField>

                      <div className="empty-state compact integration-helper">
                        {draft.engine_active_web_engine === "selenium"
                          ? (
                            <>
                              Selenium Grid target derives automatically inside the engine stack.
                              <strong>{derivedSeleniumGridUrl || " Enter an engine host URL to preview the derived grid endpoint."}</strong>
                            </>
                          )
                          : (
                            <>
                              Playwright runs inside the Test Engine service container with HelloTest-managed queue orchestration, result updates, and the provider-aware live session endpoint.
                            </>
                          )}
                      </div>
                    </div>

                    <div className="record-grid">
                      <FormField label="Live Viewer URL">
                        <input
                          placeholder={draft.engine_active_web_engine === "selenium" ? "http://localhost:7900/?autoconnect=1&resize=scale" : "http://localhost:4301/api/v1/live-session?provider=playwright"}
                          value={draft.engine_live_view_url}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_live_view_url: event.target.value }))}
                        />
                      </FormField>

                      <div className="empty-state compact integration-helper">
                        {draft.engine_active_web_engine === "selenium"
                          ? "Selenium runs expose noVNC on port 7900 by default. HelloTest derives that URL from the engine host unless you override it."
                          : "Playwright runs use the Test Engine live-session endpoint. HelloTest auto-populates this URL when Playwright is selected."}
                        {derivedTestEngineLiveViewUrl ? <strong>{derivedTestEngineLiveViewUrl}</strong> : null}
                      </div>
                    </div>

                    {canUseMobileAppium ? (<>
                    <div className="record-grid">
                      <FormField label="Mobile Engine URL">
                        <input
                          placeholder="http://mobile-engine:4312"
                          value={draft.engine_mobile_engine_url}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_mobile_engine_url: event.target.value }))}
                        />
                      </FormField>
                      <FormField label="Mobile cloud provider">
                        <select
                          value={draft.engine_mobile_cloud_provider}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_mobile_cloud_provider: event.target.value as IntegrationDraft["engine_mobile_cloud_provider"] }))}
                        >
                          <option value="none">None</option>
	                          <option value="saucelabs">Sauce Labs</option>
	                          <option value="lambdatest">LambdaTest</option>
	                          <option value="browserstack">BrowserStack</option>
	                          <option value="crossbrowser">CrossBrowser</option>
	                          <option value="other">Other</option>
                        </select>
                      </FormField>
                    </div>

                    <div className="record-grid">
                      <FormField label="Remote connection URL">
                        <input
                          placeholder="https://user:key@ondemand.us-west-1.saucelabs.com/wd/hub"
                          value={draft.engine_mobile_remote_url}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_mobile_remote_url: event.target.value }))}
                        />
                      </FormField>
                      <FormField label="Android app">
                        <input
                          placeholder="storage:filename.apk or /apps/app.apk"
                          value={draft.engine_android_app}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_android_app: event.target.value }))}
                        />
                      </FormField>
                    </div>
                    <div className="record-grid">
                      <FormField label="Device name">
                        <input
                          placeholder="Pixel 8"
                          value={draft.engine_mobile_device_name}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_mobile_device_name: event.target.value }))}
                        />
                      </FormField>
                      <FormField label="Platform version">
                        <input
                          placeholder="14"
                          value={draft.engine_mobile_platform_version}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_mobile_platform_version: event.target.value }))}
                        />
                      </FormField>
                    </div>
                    </>) : null}

                    <div className="record-grid">
                      <label className="checkbox-field">
                        <input
                          checked={!draft.engine_headless}
                          onChange={(event) => setDraft((current) => ({ ...current, engine_headless: !event.target.checked }))}
                          type="checkbox"
                        />
                        <span>Show browser while web tests run</span>
                      </label>

                      <div className="empty-state compact integration-helper">
                        Headed browser execution is the default so live runs can be watched while automated web cases are pulled from the queue.
                      </div>
                    </div>

                    <div className="record-grid">
                      <div className="empty-state compact integration-helper">
                        Derived automatically after save:
                        <strong> queue pull mode</strong>, <strong>API + web execution scope</strong>, deterministic engine defaults, and HelloTest-managed queued, running, step, case, suite, and run updates.
                      </div>
                    </div>

                    <div className="integration-readable-grid">
                      <article className="integration-readable-card">
                        <span className="integration-readable-label">Hosted at</span>
                        <strong className="integration-readable-value">{draft.base_url.trim() || "Set an engine host URL"}</strong>
                      </article>
                      <article className="integration-readable-card">
                        <span className="integration-readable-label">Health endpoint</span>
                        <strong className="integration-readable-value">{testEngineHealthUrl || "Available after a valid host URL is entered"}</strong>
                      </article>
                      <article className="integration-readable-card">
                        <span className="integration-readable-label">Capabilities endpoint</span>
                        <strong className="integration-readable-value">{testEngineCapabilitiesUrl || "Available after a valid host URL is entered"}</strong>
                      </article>
                      <article className="integration-readable-card">
                        <span className="integration-readable-label">Queue polling</span>
                        <strong className="integration-readable-value">Every {Number.parseFloat(draft.engine_queue_poll_interval_minutes) || 5} min</strong>
                      </article>
                      <article className="integration-readable-card">
                        <span className="integration-readable-label">Runtime profile</span>
                        <strong className="integration-readable-value">
                          {`${draft.engine_project_id ? "Project-specific" : "All projects"} · ${String(draft.engine_active_web_engine).toUpperCase()} · ${draft.engine_browser}`}
                        </strong>
                      </article>
                    </div>

                  </>
                ) : null}

                {isOps ? (
                  <>
                    <div className="empty-state compact integration-helper">
                      OPS Telemetry now rides on the active Test Engine host for the selected scope. Configure only the event paths, labels, and which execution events HelloTest should emit. HelloTest still sends telemetry best-effort, so a temporary OPS issue will not block the run, and the hosted engine exposes a board at <strong>/ops-telemetry</strong> where operators can filter captured logs by service.
                    </div>

                    <div className="record-grid">
                      <FormField label="Project Scope">
                        <select
                          value={draft.ops_project_id}
                          onChange={(event) => setDraft((current) => ({ ...current, ops_project_id: event.target.value }))}
                        >
                          <option value="">All projects (default)</option>
                          {projects.map((project) => (
                            <option key={project.id} value={project.id}>{project.name}</option>
                          ))}
                        </select>
                      </FormField>

                      <div className="empty-state compact integration-helper">
                        <strong>{resolvedOpsEngineHost || "No active Test Engine host available yet."}</strong>
                        <span>
                          {resolvedOpsEngineIntegration
                            ? `Using "${resolvedOpsEngineIntegration.name}" as the transport host for OPS health and event delivery.`
                            : "Create or activate a matching Test Engine integration first so HelloTest knows where to send OPS telemetry."}
                        </span>
                      </div>
                    </div>

                    <div className="record-grid">
                      <FormField label="Events Path">
                        <input
                          placeholder="/api/v1/events"
                          value={draft.ops_events_path}
                          onChange={(event) => setDraft((current) => ({ ...current, ops_events_path: event.target.value }))}
                        />
                      </FormField>

                      <FormField label="Health Path">
                        <input
                          placeholder="/health"
                          value={draft.ops_health_path}
                          onChange={(event) => setDraft((current) => ({ ...current, ops_health_path: event.target.value }))}
                        />
                      </FormField>
                    </div>

                    <div className="record-grid">
                      <FormField label="Timeout (ms)">
                        <input
                          inputMode="numeric"
                          placeholder="4000"
                          value={draft.ops_timeout_ms}
                          onChange={(event) => setDraft((current) => ({ ...current, ops_timeout_ms: event.target.value }))}
                          />
                      </FormField>
                    </div>

                    <div className="record-grid">
                      <FormField label="Service Name">
                        <input
                          placeholder="hellotest-testengine"
                          value={draft.ops_service_name}
                          onChange={(event) => setDraft((current) => ({ ...current, ops_service_name: event.target.value }))}
                        />
                      </FormField>

                      <FormField label="Environment">
                        <input
                          placeholder="production"
                          value={draft.ops_environment}
                          onChange={(event) => setDraft((current) => ({ ...current, ops_environment: event.target.value }))}
                        />
                      </FormField>
                    </div>

                    <div className="record-grid">
                      <label className="checkbox-field">
                        <input
                          checked={draft.ops_emit_step_events}
                          onChange={(event) => setDraft((current) => ({ ...current, ops_emit_step_events: event.target.checked }))}
                          type="checkbox"
                        />
                        <span>Emit step events</span>
                      </label>

                      <label className="checkbox-field">
                        <input
                          checked={draft.ops_emit_case_events}
                          onChange={(event) => setDraft((current) => ({ ...current, ops_emit_case_events: event.target.checked }))}
                          type="checkbox"
                        />
                        <span>Emit case events</span>
                      </label>
                    </div>

                    <div className="record-grid">
                      <label className="checkbox-field">
                        <input
                          checked={draft.ops_emit_suite_events}
                          onChange={(event) => setDraft((current) => ({ ...current, ops_emit_suite_events: event.target.checked }))}
                          type="checkbox"
                        />
                        <span>Emit suite events</span>
                      </label>

                      <label className="checkbox-field">
                        <input
                          checked={draft.ops_emit_run_events}
                          onChange={(event) => setDraft((current) => ({ ...current, ops_emit_run_events: event.target.checked }))}
                          type="checkbox"
                        />
                        <span>Emit run events</span>
                      </label>
                    </div>

                    <div className="integration-readable-grid">
                      <article className="integration-readable-card">
                        <span className="integration-readable-label">Transport host</span>
                        <strong className="integration-readable-value">{resolvedOpsEngineHost || "Activate a matching Test Engine integration first"}</strong>
                      </article>
                      <article className="integration-readable-card">
                        <span className="integration-readable-label">Health endpoint</span>
                        <strong className="integration-readable-value">{opsHealthUrl || "Available after a host is resolved"}</strong>
                      </article>
                      <article className="integration-readable-card">
                        <span className="integration-readable-label">Event endpoint</span>
                        <strong className="integration-readable-value">{opsEventsUrl || "Available after a host is resolved"}</strong>
                      </article>
                      <article className="integration-readable-card">
                        <span className="integration-readable-label">Telemetry board</span>
                        <strong className="integration-readable-value">{opsBoardUrl || "Available after a host is resolved"}</strong>
                      </article>
                      <article className="integration-readable-card">
                        <span className="integration-readable-label">Telemetry profile</span>
                        <strong className="integration-readable-value">
                          {`${draft.ops_service_name || "hellotest-testengine"} · ${draft.ops_environment || "production"} · ${opsEmitSummary}`}
                        </strong>
                      </article>
                    </div>

                  </>
                ) : null}

                {canTestConnection ? <IntegrationConnectionTest input={testDraftInput} scopeKey={`${projectId}:${isCreating ? "new" : selectedIntegrationId}`} /> : null}

                <label className="checkbox-field">
                  <input
                    checked={draft.is_active}
                    onChange={(event) => setDraft((current) => ({ ...current, is_active: event.target.checked }))}
                    type="checkbox"
                  />
                  <span>Mark as active</span>
                </label>

                <div className="action-row">
                  <button className="primary-button" type="submit">{isCreating ? "Create integration" : "Save integration"}</button>
                  {!isCreating && selectedIntegration ? (
                    <button className="ghost-button danger" onClick={() => void handleDelete()} type="button">
                      Delete integration
                    </button>
                  ) : null}
                </div>
                </form>
              ) : (
                <div className="empty-state compact">Choose an integration tile or create a new one.</div>
              )}
            </Panel>
          )}
          isDetailOpen={isCreating || Boolean(selectedIntegration)}
        />
    </div>
  );
}
