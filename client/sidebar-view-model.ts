import type { PluginTheme } from "@getpaseo/plugin";

export type SidebarViewMode = "cockpit" | "workspaces";

export type WorkspaceIndicator =
  "needs_input" | "failed" | "running" | "waiting" | "attention" | "done";

export interface SidebarHostInput {
  serverId: string;
  label: string;
  status: string;
}

export interface ResolvedSidebarHost {
  id: string;
  label: string;
}

export function nextSidebarViewMode(mode: SidebarViewMode): SidebarViewMode {
  return mode === "cockpit" ? "workspaces" : "cockpit";
}

export function resolveSidebarHost(
  hosts: readonly SidebarHostInput[],
  preferred?: ResolvedSidebarHost | null,
): ResolvedSidebarHost {
  if (preferred) {
    const match = hosts.find((host) => host.serverId === preferred.id);
    if (match) {
      return { id: match.serverId, label: match.label || preferred.label };
    }
    if (hosts.length === 0) {
      return preferred;
    }
  }
  const online = hosts.find((host) => host.status === "online");
  if (online) {
    return { id: online.serverId, label: online.label };
  }
  if (hosts.length > 0) {
    return { id: hosts[0].serverId, label: hosts[0].label };
  }
  return { id: "default", label: "Paseo" };
}

export function workspaceDisplayTitle(workspace: {
  title: string | null;
  name: string;
}): string {
  const trimmed = workspace.title?.trim();
  return trimmed ? trimmed : workspace.name;
}

export function workspaceSubtitle(workspace: {
  branch: string | null;
  indicatorLabel: string | null;
}): string | null {
  const parts = [workspace.branch, workspace.indicatorLabel]
    .map((part) => part?.trim() ?? "")
    .filter((part) => part.length > 0);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export type IndicatorColorKey = Extract<
  keyof PluginTheme["colors"],
  | "statusWarning"
  | "statusDanger"
  | "statusSuccess"
  | "accent"
  | "foregroundMuted"
>;

const INDICATOR_COLOR_MAP: Record<WorkspaceIndicator, IndicatorColorKey> = {
  needs_input: "statusWarning",
  failed: "statusDanger",
  running: "statusSuccess",
  waiting: "accent",
  attention: "accent",
  done: "foregroundMuted",
};

export function workspaceIndicatorColorKey(
  indicator: WorkspaceIndicator,
): IndicatorColorKey {
  return INDICATOR_COLOR_MAP[indicator];
}
