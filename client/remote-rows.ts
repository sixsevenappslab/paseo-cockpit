import type {
  PluginAgentSnapshot,
  PluginWorkspaceSnapshot,
} from "@getpaseo/plugin";
import type { GroupKey } from "@getpaseo/plugin/client";
import type { RowT } from "../shared/cockpit";
import { t, type Language } from "../shared/i18n";

// Rows for sessions on other hosts, built from the client's live state because the plugin server
// only reaches its own daemon. Pure: no React Native or Node imports.

const RemoteReasons = ["finished", "error", "permission"] as const;

export interface RemoteAgent {
  id: string;
  hostId: string;
  workspaceId: string;
  provider: string;
  status: PluginAgentSnapshot["status"];
  backgroundWork: boolean;
  requiresAttention: boolean;
  attentionReason: (typeof RemoteReasons)[number] | null;
  parentId: string | null;
  title: string | null;
  cwd: string;
  model: string | null;
  mode: string | null;
  thinking: string | null;
  /** epoch s, rounded down to the minute so streaming does not re-render the list */
  lastActivity: number | null;
}

export interface RemoteWorkspace {
  id: string;
  hostId: string;
  name: string;
  project: string | null;
  branch: string | null;
}

/** Collection hooks return refs, so the snapshot travels JSON-encoded in the group title. */
export function encodeRemoteAgent(agent: PluginAgentSnapshot): GroupKey {
  const activity = Date.parse(agent.lastActivityAt);
  const value: RemoteAgent = {
    id: agent.id,
    hostId: agent.hostId,
    workspaceId: agent.workspaceId,
    provider: agent.provider,
    status: agent.status,
    backgroundWork: (agent.backgroundWork?.count ?? 0) > 0,
    requiresAttention: agent.requiresAttention,
    attentionReason: agent.attentionReason,
    parentId: agent.parentAgentId,
    title: agent.title,
    cwd: agent.cwd,
    model: agent.model,
    mode: agent.currentModeId,
    thinking: agent.thinkingOptionId,
    lastActivity: Number.isFinite(activity)
      ? Math.floor(activity / 60_000) * 60
      : null,
  };
  return { key: `${agent.hostId}:${agent.id}`, title: JSON.stringify(value) };
}

export function encodeRemoteWorkspace(
  workspace: PluginWorkspaceSnapshot,
): GroupKey {
  const value: RemoteWorkspace = {
    id: workspace.id,
    hostId: workspace.hostId,
    name: workspace.title ?? workspace.name,
    project: workspace.projectDisplayName,
    branch: workspace.branch,
  };
  return {
    key: `${workspace.hostId}:${workspace.id}`,
    title: JSON.stringify(value),
  };
}

export function decodeGroups<T>(
  groups: readonly { title: string | null }[],
): T[] {
  return groups.flatMap((group) =>
    group.title ? [JSON.parse(group.title) as T] : [],
  );
}

const isActive = (agent: RemoteAgent) =>
  agent.status === "running" ||
  agent.status === "initializing" ||
  agent.backgroundWork;

function remoteState(
  agent: RemoteAgent,
  activeChildren: number,
  lang: Language,
): Pick<RowT, "state" | "detail"> {
  if (
    agent.status === "error" ||
    (agent.attentionReason === "error" && !isActive(agent))
  )
    return { state: "error", detail: null };
  if (agent.attentionReason === "permission")
    return { state: "waiting", detail: t(lang, "sessions.pendingPermission") };
  if (isActive(agent) || activeChildren > 0)
    return { state: "working", detail: null };
  if (agent.attentionReason === "finished" || agent.requiresAttention)
    return { state: "review", detail: t(lang, "sessions.turnFinished") };
  return { state: "idle", detail: null };
}

export function buildRemoteRows(
  agents: readonly RemoteAgent[],
  workspaces: readonly RemoteWorkspace[],
  hostLabels: ReadonlyMap<string, string>,
  lang: Language = "en",
): RowT[] {
  const key = (hostId: string, id: string) => `${hostId}:${id}`;
  const byKey = new Map(agents.map((a) => [key(a.hostId, a.id), a]));
  const workspaceByKey = new Map(
    workspaces.map((w) => [key(w.hostId, w.id), w]),
  );
  // Subagents fold into their topmost listed ancestor, as in the local list.
  const rootOf = (agent: RemoteAgent): RemoteAgent => {
    const seen = new Set([agent.id]);
    let root = agent;
    while (root.parentId && !seen.has(root.parentId)) {
      const parent = byKey.get(key(root.hostId, root.parentId));
      if (!parent) break;
      seen.add(parent.id);
      root = parent;
    }
    return root;
  };
  const children = new Map<RemoteAgent, RemoteAgent[]>();
  for (const agent of agents) {
    const root = rootOf(agent);
    const list = children.get(root) ?? [];
    if (root !== agent) list.push(agent);
    children.set(root, list);
  }
  return [...children].map(([agent, subagents]) => {
    const workspace = workspaceByKey.get(key(agent.hostId, agent.workspaceId));
    const activeSubagents = subagents.filter(isActive).length;
    return {
      source: "paseo",
      ref: agent.id,
      name: agent.title?.slice(0, 80) || agent.id.slice(0, 8),
      branch: workspace?.branch ?? null,
      harness: agent.provider.split("/")[0] || "-",
      model: agent.model,
      thinking: agent.thinking,
      mode: agent.mode,
      cwd: agent.cwd,
      project: workspace?.project ?? null,
      workspace: workspace?.name ?? null,
      ...remoteState(agent, activeSubagents, lang),
      runningSince: null,
      lastActivity: agent.lastActivity,
      subagents: subagents.length,
      activeSubagents: activeSubagents || null,
      subagentsPartial: false,
      parentRef: agent.parentId,
      idleDays: null,
      host: {
        id: agent.hostId,
        label: hostLabels.get(agent.hostId) ?? agent.hostId,
        remote: true,
      },
    };
  });
}
