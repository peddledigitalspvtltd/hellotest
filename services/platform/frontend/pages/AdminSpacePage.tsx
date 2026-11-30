import { IntegrationsWorkspacePage, useWorkflowProviderConnections } from "./IntegrationsWorkspacePage";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Navigate, useSearchParams } from "react-router-dom";
import { ActivityIcon, LayersIcon, PlugIcon, UsersIcon } from "../src/platform/components/AppIcons";
import { useAuth } from "../src/auth/AuthContext";
import { AppErrorState } from "../src/platform/components/AppErrorBoundary";
import { PageHeader } from "../src/shared/components/PageHeader";
import { SubnavTabs } from "../src/shared/components/SubnavTabs";
import { useFeatureFlags } from "../src/platform/hooks/useFeatureFlags";
import { api } from "../src/lib/api";
import { asArray } from "../src/shared/lib/collectionGuards";
import { areFeatureFlagsEnabled } from "../src/platform/lib/featureFlags";
import { hasPermission } from "../src/platform/lib/permissions";
import { queryKeys } from "../src/platform/lib/queryKeys";

import { PeoplePage } from "./PeoplePage";
import { SettingsPage } from "./SettingsPage";

type AdminSpaceSection = "users" | "roles" | "integrations" | "settings";

const ADMIN_SECTIONS: AdminSpaceSection[] = ["users", "roles", "integrations", "settings"];
const SECTION_DESCRIPTIONS: Record<AdminSpaceSection, string> = {
  users: "Manage workspace users and their access assignments.",
  roles: "Configure roles and their permissions.",
  integrations: "Manage provider, engine, authentication, and work tracker connections.",
  settings: "Set workspace defaults, AI policy, metrics, and localization."
};
const ADMIN_SECTION_FEATURES: Record<AdminSpaceSection, string[]> = {
  users: ["hellotest.ops.admin"],
  roles: ["hellotest.ops.admin"],
  integrations: ["hellotest.api.integrations"],
  settings: ["hellotest.ops.settings"]
};

const normalizeSection = (value: string | null): AdminSpaceSection | null =>
  ADMIN_SECTIONS.includes(value as AdminSpaceSection) ? (value as AdminSpaceSection) : null;

export function AdminSpacePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { session } = useAuth();
  const featureFlagsQuery = useFeatureFlags();
  const sectionAccess: Record<AdminSpaceSection, boolean> = {
    users: hasPermission(session, "user.view"),
    roles: hasPermission(session, "role.view"),
    integrations: hasPermission(session, "integration.view"),
    settings: hasPermission(session, "settings.view")
  };
  const isSectionEnabled = (section: AdminSpaceSection) => sectionAccess[section]
    && areFeatureFlagsEnabled(featureFlagsQuery.data, ADMIN_SECTION_FEATURES[section]);
  const usersQuery = useQuery({ queryKey: queryKeys.users(), queryFn: api.users.list, enabled: isSectionEnabled("users") });
  const rolesQuery = useQuery({ queryKey: queryKeys.roles(), queryFn: api.roles.list, enabled: isSectionEnabled("roles") });
  const integrationsQuery = useQuery({
    queryKey: queryKeys.integrations.scoped("admin-space"),
    queryFn: () => api.integrations.list(),
    enabled: isSectionEnabled("integrations")
  });
  const workflowProviders = useWorkflowProviderConnections(isSectionEnabled("integrations"));


  const requestedSection = normalizeSection(searchParams.get("section")) || (searchParams.get("view") === "roles" ? "roles" : "users");
  const visibleSections = ADMIN_SECTIONS.filter(isSectionEnabled);
  const activeSection = visibleSections.includes(requestedSection) ? requestedSection : (visibleSections[0] || "settings");
  const users = asArray(usersQuery.data);
  const roles = asArray(rolesQuery.data);
  const integrations = [...asArray(integrationsQuery.data), ...(workflowProviders.enabled ? (workflowProviders.connections.data || []).filter(connection => connection.kind === "http") : []).map(connection => ({ is_active: connection.enabled }))];
  const adminTabItems: Array<{ value: AdminSpaceSection; label: string; meta: string; icon: ReactNode }> = [
    { value: "users", label: "Users", meta: `${users.length} records`, icon: <UsersIcon /> },
    { value: "roles", label: "Roles", meta: `${roles.length} records`, icon: <LayersIcon /> },
    { value: "integrations", label: "Integrations", meta: `${integrations.length} configured`, icon: <PlugIcon /> },
    { value: "settings", label: "Settings", meta: "AI & workspace governance", icon: <ActivityIcon /> }
  ];
  const visibleAdminTabItems = adminTabItems.filter((item) => visibleSections.includes(item.value));

  const handleSectionChange = (section: AdminSpaceSection) => {
    const nextParams = new URLSearchParams();
    nextParams.set("section", section);
    setSearchParams(nextParams, { replace: false });
  };

  if (searchParams.get("section") === "health") return <Navigate to="/ops-telemetry?monitoring=health" replace />;
  if (searchParams.get("settings") === "mcpServers" || searchParams.get("integration") === "mcpServers") return <Navigate to="/mcp-servers" replace />;

  if (!visibleSections.length) {
    return (
      <div className="page-content admin-space-page">
        <PageHeader
          eyebrow="Administration"
          title="Admin Space"
          description="Manage users, access roles, connected systems, and workspace preferences from one administration surface."
        />
        <AppErrorState
          fallbackMessage="No enabled administration section is available for your workspace permissions."
          title="Administration access unavailable"
        />
      </div>
    );
  }

  return (
    <div className="page-content admin-space-page">
      <PageHeader
        eyebrow="Administration"
        title="Admin Space"
        description={SECTION_DESCRIPTIONS[activeSection]}
      />

      <SubnavTabs
        ariaLabel="Admin Space sections"
        className="admin-space-tabs"
        items={visibleAdminTabItems}
        onChange={handleSectionChange}
        showIndicator={false}
        value={activeSection}
      />

      <section className="admin-space-section" aria-label={`${activeSection} section`}>
        {activeSection === "users" ? <PeoplePage embedded forcedView="users" /> : null}
        {activeSection === "roles" ? <PeoplePage embedded forcedView="roles" /> : null}
        {activeSection === "integrations" ? <IntegrationsWorkspacePage embedded /> : null}
        {activeSection === "settings" ? <SettingsPage embedded /> : null}
      </section>
    </div>
  );
}
