import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import type { GroupKey } from "@getpaseo/plugin/client";
import type { OverviewT, RowT } from "../shared/cockpit";
import {
  isPendingPermissionDetail,
  isTurnFinishedDetail,
  t,
  type Language,
} from "../shared/i18n";

export type LiveAgentStatus = PluginAgentSnapshot["status"];
export type LiveAttentionReason = NonNullable<
  PluginAgentSnapshot["attentionReason"]
>;

export interface LiveAgentState {
  id: string;
  status: LiveAgentStatus;
  backgroundWorkCount: number;
  requiresAttention: boolean;
  attentionReason: LiveAttentionReason | null;
  parentId: string | null;
}

export interface OptimisticWorkingEntry {
  startedAtS: number;
  expiresAtMs: number;
}

const VALID_STATUSES: ReadonlySet<string> = new Set<LiveAgentStatus>([
  "initializing",
  "idle",
  "running",
  "error",
  "closed",
]);

const VALID_REASONS: ReadonlySet<string> = new Set<LiveAttentionReason>([
  "finished",
  "error",
  "permission",
]);

export const OPTIMISTIC_GRACE_MS = 6_000;
const EMPTY_OPTIMISTIC: ReadonlyMap<string, OptimisticWorkingEntry> = new Map();

const optimisticWorkingByHost = new Map<
  string,
  Map<string, OptimisticWorkingEntry>
>();
const optimisticSnapshotByHost = new Map<
  string,
  ReadonlyMap<string, OptimisticWorkingEntry>
>();
const optimisticListenersByHost = new Map<string, Set<() => void>>();
const optimisticTimersByHost = new Map<string, ReturnType<typeof setTimeout>>();

function isActiveStatus(status: LiveAgentStatus): boolean {
  return status === "running" || status === "initializing";
}

function notifyOptimisticListeners(hostId: string): void {
  const listeners = optimisticListenersByHost.get(hostId);
  if (!listeners) return;
  for (const listener of [...listeners]) listener();
}

function scheduleOptimisticExpiry(hostId: string, nowMs = Date.now()): void {
  const pending = optimisticTimersByHost.get(hostId);
  if (pending) {
    clearTimeout(pending);
    optimisticTimersByHost.delete(hostId);
  }
  const entries = optimisticWorkingByHost.get(hostId);
  if (!entries || entries.size === 0) return;

  let earliest = Number.POSITIVE_INFINITY;
  for (const entry of entries.values()) {
    if (entry.expiresAtMs < earliest) earliest = entry.expiresAtMs;
  }
  const delay = Math.max(0, earliest - nowMs);
  const timer = setTimeout(() => {
    optimisticTimersByHost.delete(hostId);
    sweepExpiredOptimistic(hostId, Date.now());
  }, delay);
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref(): void }).unref();
  }
  optimisticTimersByHost.set(hostId, timer);
}

function publishOptimisticSnapshot(hostId: string, nowMs = Date.now()): void {
  const entries = optimisticWorkingByHost.get(hostId);
  if (!entries || entries.size === 0) {
    optimisticWorkingByHost.delete(hostId);
    optimisticSnapshotByHost.delete(hostId);
    const pending = optimisticTimersByHost.get(hostId);
    if (pending) {
      clearTimeout(pending);
      optimisticTimersByHost.delete(hostId);
    }
  } else {
    optimisticSnapshotByHost.set(hostId, new Map(entries));
    scheduleOptimisticExpiry(hostId, nowMs);
  }
  notifyOptimisticListeners(hostId);
}

function sweepExpiredOptimistic(hostId: string, nowMs: number): void {
  const entries = optimisticWorkingByHost.get(hostId);
  if (!entries) return;
  let removed = false;
  for (const [ref, entry] of entries) {
    if (nowMs >= entry.expiresAtMs) {
      entries.delete(ref);
      removed = true;
    }
  }
  if (removed) publishOptimisticSnapshot(hostId, nowMs);
  else if (entries.size > 0) scheduleOptimisticExpiry(hostId, nowMs);
}

/**
 * Encodes only the state fields Cockpit cares about, omitting `updatedAt` and
 * `lastActivityAt` so streaming tokens do not trigger extra sidebar renders.
 */
export function encodeLiveAgentGroup(
  agent: Pick<
    PluginAgentSnapshot,
    | "id"
    | "hostId"
    | "status"
    | "requiresAttention"
    | "attentionReason"
    | "parentAgent"
    | "parentAgentId"
  > & {
    backgroundWork?: PluginAgentSnapshot["backgroundWork"] | null;
  },
): GroupKey {
  const bg = (agent.backgroundWork?.count ?? 0) > 0 ? 1 : 0;
  const attention = agent.requiresAttention ? 1 : 0;
  const reason = agent.attentionReason ?? "";
  const parentId = agent.parentAgent?.id ?? agent.parentAgentId ?? "";
  return {
    key: `${agent.hostId}:${agent.id}`,
    title: `${agent.status}|${bg}|${attention}|${reason}|${parentId}`,
  };
}

/** Parses `useAgents({ groupBy: encodeLiveAgentGroup })` groups into a lookup map. */
export function decodeLiveAgentGroups(
  groups: readonly {
    key: string;
    title: string | null;
    items: readonly { id: string }[];
  }[],
): ReadonlyMap<string, LiveAgentState> {
  const byId = new Map<string, LiveAgentState>();
  for (const group of groups) {
    const id = group.items[0]?.id;
    if (!id || !group.title) continue;
    const parts = group.title.split("|");
    if (parts.length < 5) continue;
    const [statusRaw, bgRaw, attentionRaw, reasonRaw] = parts;
    if (!VALID_STATUSES.has(statusRaw)) continue;
    const status = statusRaw as LiveAgentStatus;
    const backgroundWorkCount = bgRaw === "1" ? 1 : 0;
    const requiresAttention = attentionRaw === "1";
    const attentionReason = VALID_REASONS.has(reasonRaw)
      ? (reasonRaw as LiveAttentionReason)
      : null;
    const parentRaw = parts.slice(4).join("|");
    byId.set(id, {
      id,
      status,
      backgroundWorkCount,
      requiresAttention,
      attentionReason,
      parentId: parentRaw || null,
    });
  }
  return byId;
}

/** Produces a deterministic signature used to coalesce background overview refetches. */
export function liveAgentSignature(
  liveById: ReadonlyMap<string, LiveAgentState>,
): string {
  if (liveById.size === 0) return "";
  return [...liveById.values()]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(
      (agent) =>
        `${agent.id}:${agent.status}:${agent.backgroundWorkCount}:${agent.requiresAttention ? 1 : 0}:${agent.attentionReason ?? ""}:${agent.parentId ?? ""}`,
    )
    .join("\n");
}

function findRootId(
  agent: LiveAgentState,
  liveById: ReadonlyMap<string, LiveAgentState>,
): string | null {
  let root: string | null = null;
  let nextId =
    agent.parentId && agent.parentId !== agent.id ? agent.parentId : null;
  const seen = new Set<string>([agent.id]);
  while (nextId) {
    if (seen.has(nextId)) return null;
    const parent = liveById.get(nextId);
    if (!parent) break;
    seen.add(nextId);
    root = nextId;
    nextId =
      parent.parentId && parent.parentId !== parent.id ? parent.parentId : null;
  }
  return root;
}

function activeChildrenByRoot(
  liveById: ReadonlyMap<string, LiveAgentState>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const agent of liveById.values()) {
    const rootId = findRootId(agent, liveById);
    if (!rootId) continue;
    if (isActiveStatus(agent.status) || agent.backgroundWorkCount > 0) {
      counts.set(rootId, (counts.get(rootId) ?? 0) + 1);
    }
  }
  return counts;
}

/** Reads the currently tracked running start times for `hostId` without mutating state. */
export function readLiveRunningSince(
  store: ReadonlyMap<string, ReadonlyMap<string, number>>,
  hostId: string,
): ReadonlyMap<string, number> | undefined {
  return store.get(hostId);
}

/**
 * Synchronizes when each top-level agent was first seen active so live `"working"`
 * transitions retain a stable elapsed timer before the next server poll.
 */
export function syncLiveRunningSince(
  store: Map<string, Map<string, number>>,
  hostId: string,
  liveById: ReadonlyMap<string, LiveAgentState>,
  nowS: number,
): ReadonlyMap<string, number> {
  const childCounts = activeChildrenByRoot(liveById);
  const activeIds = new Set<string>();
  for (const agent of liveById.values()) {
    if (findRootId(agent, liveById)) continue;
    const active =
      isActiveStatus(agent.status) ||
      agent.backgroundWorkCount > 0 ||
      (childCounts.get(agent.id) ?? 0) > 0;
    if (active) activeIds.add(agent.id);
  }

  let hostMap = store.get(hostId);
  if (activeIds.size === 0) {
    if (hostMap) store.delete(hostId);
    return new Map();
  }
  if (!hostMap) {
    hostMap = new Map();
    store.set(hostId, hostMap);
  }
  for (const id of hostMap.keys()) {
    if (!activeIds.has(id)) hostMap.delete(id);
  }
  for (const id of activeIds) {
    if (!hostMap.has(id)) hostMap.set(id, nowS);
  }
  return hostMap;
}

/**
 * Records accepted Cockpit sends for `hostId` so rows render as `"working"` immediately
 * without mutating React Query's cached server snapshot.
 */
export function markOptimisticWorking(
  hostId: string,
  refs: readonly string[],
  nowMs = Date.now(),
  graceMs = OPTIMISTIC_GRACE_MS,
): void {
  if (refs.length === 0) return;
  let entries = optimisticWorkingByHost.get(hostId);
  if (!entries) {
    entries = new Map();
    optimisticWorkingByHost.set(hostId, entries);
  }
  for (const [ref, entry] of entries) {
    if (nowMs >= entry.expiresAtMs) entries.delete(ref);
  }
  const startedAtS = Math.floor(nowMs / 1000);
  const expiresAtMs = nowMs + graceMs;
  for (const ref of refs) {
    entries.set(ref, { startedAtS, expiresAtMs });
  }
  publishOptimisticSnapshot(hostId, nowMs);
}

/** Prunes expired optimistic entries and entries already confirmed active by `liveById`. */
export function pruneConfirmedOptimistic(
  hostId: string,
  liveById: ReadonlyMap<string, LiveAgentState>,
  nowMs = Date.now(),
): void {
  const entries = optimisticWorkingByHost.get(hostId);
  if (!entries || entries.size === 0) return;
  let changed = false;
  for (const [ref, entry] of entries) {
    const live = liveById.get(ref);
    const confirmedLive = Boolean(live && isActiveStatus(live.status));
    if (nowMs >= entry.expiresAtMs || confirmedLive) {
      entries.delete(ref);
      changed = true;
    }
  }
  if (changed) publishOptimisticSnapshot(hostId, nowMs);
}

export function subscribeOptimisticWorking(
  hostId: string,
  listener: () => void,
): () => void {
  let listeners = optimisticListenersByHost.get(hostId);
  if (!listeners) {
    listeners = new Set();
    optimisticListenersByHost.set(hostId, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = optimisticListenersByHost.get(hostId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) optimisticListenersByHost.delete(hostId);
  };
}

export function getOptimisticWorkingSnapshot(
  hostId: string,
): ReadonlyMap<string, OptimisticWorkingEntry> {
  return optimisticSnapshotByHost.get(hostId) ?? EMPTY_OPTIMISTIC;
}

/** Clears optimistic entries and pending expiry timers for `hostId`. */
export function clearOptimisticWorking(hostId: string): void {
  const hadData =
    optimisticWorkingByHost.has(hostId) ||
    optimisticSnapshotByHost.has(hostId) ||
    optimisticTimersByHost.has(hostId);
  optimisticWorkingByHost.delete(hostId);
  optimisticSnapshotByHost.delete(hostId);
  const timer = optimisticTimersByHost.get(hostId);
  if (timer) {
    clearTimeout(timer);
    optimisticTimersByHost.delete(hostId);
  }
  if (hadData) notifyOptimisticListeners(hostId);
}

function promoteToWorking(row: RowT, startedAt: number): RowT {
  const runningSince = row.runningSince ?? startedAt;
  const lastActivity =
    row.lastActivity !== null
      ? Math.max(row.lastActivity, runningSince)
      : runningSince;
  if (
    row.state === "working" &&
    row.detail === null &&
    row.replyHint == null &&
    row.runningSince !== null &&
    row.lastActivity === lastActivity
  ) {
    return row;
  }
  return {
    ...row,
    state: "working",
    detail: null,
    replyHint: null,
    runningSince,
    lastActivity,
  };
}

function overlayRow(
  row: RowT,
  liveById: ReadonlyMap<string, LiveAgentState>,
  childCounts: ReadonlyMap<string, number>,
  options: {
    nowMs: number;
    runningSinceById?: ReadonlyMap<string, number>;
    optimisticWorkingById?: ReadonlyMap<string, OptimisticWorkingEntry>;
    lang?: Language;
  },
): RowT {
  if (row.source !== "paseo") return row;
  const lang = options.lang ?? "en";

  const opt = options.optimisticWorkingById?.get(row.ref);
  const optActive = Boolean(opt && options.nowMs < opt.expiresAtMs);
  if (optActive && opt) {
    return promoteToWorking(
      row,
      options.runningSinceById?.get(row.ref) ?? opt.startedAtS,
    );
  }

  const live = liveById.get(row.ref);
  if (!live) return row;

  const liveActive = isActiveStatus(live.status);
  const childActive = (childCounts.get(row.ref) ?? 0) > 0;
  const bgActive = live.backgroundWorkCount > 0;

  if (
    live.status === "error" ||
    (live.attentionReason === "error" && !liveActive)
  ) {
    if (row.state === "blocked" || row.state === "error") return row;
    return {
      ...row,
      state: "error",
      detail:
        row.state === "waiting" || row.state === "review" ? null : row.detail,
      replyHint: null,
      runningSince: null,
    };
  }

  if (live.attentionReason === "permission") {
    const pendingText = t(lang, "sessions.pendingPermission");
    if (
      row.state === "waiting" &&
      row.detail === pendingText &&
      row.replyHint == null &&
      row.runningSince === null
    ) {
      return row;
    }
    return {
      ...row,
      state: "waiting",
      detail: pendingText,
      replyHint: null,
      runningSince: null,
    };
  }

  if (liveActive || childActive || bgActive) {
    const startedAt =
      options.runningSinceById?.get(row.ref) ??
      Math.floor(options.nowMs / 1000);
    return promoteToWorking(row, startedAt);
  }

  if (row.state === "blocked") return row;
  if (row.state === "working" && (row.activeSubagents ?? 0) > 0) return row;

  if (live.attentionReason === "finished" || live.requiresAttention) {
    const finishedText = t(lang, "sessions.turnFinished");
    if (
      row.state === "review" &&
      isTurnFinishedDetail(row.detail) &&
      row.detail === finishedText &&
      row.runningSince === null
    ) {
      return row;
    }
    return {
      ...row,
      state: "review",
      detail: finishedText,
      runningSince: null,
    };
  }

  if (
    row.state === "working" ||
    row.state === "review" ||
    row.state === "error" ||
    (row.state === "waiting" && isPendingPermissionDetail(row.detail))
  ) {
    return {
      ...row,
      state: "idle",
      detail: null,
      runningSince: null,
    };
  }

  return row;
}

/**
 * Overlays live Paseo agent states onto the cached server `OverviewT` snapshot so
 * state transitions render in the same frame without waiting for RPC polling.
 */
export function overlayLiveAgents(
  overview: OverviewT,
  liveById: ReadonlyMap<string, LiveAgentState>,
  options: {
    nowMs: number;
    runningSinceById?: ReadonlyMap<string, number>;
    optimisticWorkingById?: ReadonlyMap<string, OptimisticWorkingEntry>;
    lang?: Language;
  },
): OverviewT {
  if (
    liveById.size === 0 &&
    (!options.optimisticWorkingById || options.optimisticWorkingById.size === 0)
  ) {
    return overview;
  }
  const childCounts = activeChildrenByRoot(liveById);
  let changed = false;
  const rows = overview.rows.map((row) => {
    const next = overlayRow(row, liveById, childCounts, options);
    if (next !== row) changed = true;
    return next;
  });
  return changed ? { ...overview, rows } : overview;
}
