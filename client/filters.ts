import { HARNESS_NAMES, type RowT } from "../shared/cockpit";
import { t, type Language, type MessageKey } from "../shared/i18n";
import { contextView, needsReply } from "./model";

// Pure session filter, range, sort, and chip helpers. No React Native or Node imports.

export const TIME_RANGES = ["24h", "7d", "all"] as const;
export type TimeRange = (typeof TIME_RANGES)[number];

export const SORT_MODES = ["priority", "recent", "context"] as const;
export type SortMode = (typeof SORT_MODES)[number];

export const AGENT_ROLES = [
  "root",
  "subagent",
  "with_subagents",
  "with_pr",
] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export const STATE_FILTERS = [
  "reply",
  "waiting",
  "blocked",
  "error",
  "working",
  "review",
  "idle",
  "dead",
] as const;
export type StateFilter = (typeof STATE_FILTERS)[number];

export interface HostOption {
  id: string;
  label: string;
}

export interface SessionFilters {
  query: string;
  hosts: string[];
  harnesses: string[];
  states: StateFilter[];
  projects: string[];
  roles: AgentRole[];
  range: TimeRange;
  sort: SortMode;
}

export const DEFAULT_FILTERS: SessionFilters = {
  query: "",
  hosts: [],
  harnesses: [],
  states: [],
  projects: [],
  roles: [],
  range: "all",
  sort: "priority",
};

export type ActiveChipKind =
  | "query"
  | "host"
  | "harness"
  | "state"
  | "project"
  | "role"
  | "range";

export interface ActiveChip {
  id: string;
  kind: ActiveChipKind;
  value: string;
  label: string;
}

const RANGE_SECONDS: Record<Exclude<TimeRange, "all">, number> = {
  "24h": 86_400,
  "7d": 604_800,
};

const STATE_FILTER_KEYS: Record<StateFilter, MessageKey> = {
  reply: "filters.stateReply",
  waiting: "filters.stateWaiting",
  blocked: "filters.stateBlocked",
  error: "filters.stateError",
  working: "filters.stateWorking",
  review: "filters.stateReview",
  idle: "filters.stateIdle",
  dead: "filters.stateDead",
};

const ROLE_FILTER_KEYS: Record<AgentRole, MessageKey> = {
  root: "filters.roleRoot",
  subagent: "filters.roleSubagent",
  with_subagents: "filters.roleWithSubagents",
  with_pr: "filters.roleWithPr",
};

const RANGE_KEYS: Record<TimeRange, MessageKey> = {
  "24h": "filters.range24h",
  "7d": "filters.range7d",
  all: "filters.rangeAll",
};

const SORT_KEYS: Record<SortMode, MessageKey> = {
  priority: "filters.sortPriority",
  recent: "filters.sortRecent",
  context: "filters.sortContext",
};

export function stateFilterLabel(
  state: StateFilter,
  lang: Language = "en",
): string {
  return t(lang, STATE_FILTER_KEYS[state]);
}

export function roleFilterLabel(
  role: AgentRole,
  lang: Language = "en",
): string {
  return t(lang, ROLE_FILTER_KEYS[role]);
}

export function rangeLabel(range: TimeRange, lang: Language = "en"): string {
  return t(lang, RANGE_KEYS[range]);
}

export function sortModeLabel(sort: SortMode, lang: Language = "en"): string {
  return t(lang, SORT_KEYS[sort]);
}

export function toggleFilterValue<T extends string>(
  list: readonly T[],
  value: T,
): T[] {
  return list.includes(value)
    ? list.filter((item) => item !== value)
    : [...list, value];
}

export function countActiveFilters(filters: SessionFilters): number {
  return (
    (filters.query.trim() ? 1 : 0) +
    filters.hosts.length +
    filters.harnesses.length +
    filters.states.length +
    filters.projects.length +
    filters.roles.length +
    (filters.range !== "all" ? 1 : 0)
  );
}

export function hasActiveFilters(filters: SessionFilters): boolean {
  return countActiveFilters(filters) > 0;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  for (let i = 0; i < sa.length; i += 1) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

/** Compares filter criteria only (ignoring `sort`) so re-sorting preserves selection. */
export function filtersCriteriaEqual(
  a: SessionFilters,
  b: SessionFilters,
): boolean {
  return (
    a.query.trim() === b.query.trim() &&
    a.range === b.range &&
    sameList(a.hosts, b.hosts) &&
    sameList(a.harnesses, b.harnesses) &&
    sameList(a.states, b.states) &&
    sameList(a.projects, b.projects) &&
    sameList(a.roles, b.roles)
  );
}

export function availableHarnesses(
  rows: readonly RowT[],
  selected: readonly string[] = [],
): string[] {
  const present = new Set<string>();
  for (const row of rows) {
    const h = row.harness.trim().toLowerCase();
    if (h) present.add(h);
  }
  for (const item of selected) {
    const h = item.trim().toLowerCase();
    if (h) present.add(h);
  }
  if (present.size === 0) return [...HARNESS_NAMES];
  const canonical: string[] = [];
  for (const name of HARNESS_NAMES) {
    if (present.has(name)) {
      canonical.push(name);
      present.delete(name);
    }
  }
  const extras = [...present].sort((a, b) => a.localeCompare(b));
  return [...canonical, ...extras];
}

export function availableProjects(
  rows: readonly RowT[],
  selected: readonly string[] = [],
): string[] {
  const names = new Set<string>();
  for (const row of rows) {
    const p = row.project?.trim();
    if (p) names.add(p);
  }
  for (const item of selected) {
    const p = item.trim();
    if (p) names.add(p);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

function isRowWorking(row: RowT): boolean {
  return (
    row.state === "working" ||
    ((row.state === "idle" || row.state === "review") &&
      (row.activeSubagents ?? 0) > 0)
  );
}

function matchesQuery(row: RowT, needle: string): boolean {
  const fields = [
    row.name,
    row.host?.label,
    row.project,
    row.workspace,
    row.branch,
    row.model,
    row.harness,
    row.summary,
    row.detail,
    row.pr ? `#${row.pr.number}` : null,
    row.pr ? String(row.pr.number) : null,
  ];
  return fields.some((value) => value?.toLowerCase().includes(needle) ?? false);
}

function matchesRole(row: RowT, role: AgentRole): boolean {
  switch (role) {
    case "root":
      return row.parentRef === null;
    case "subagent":
      return row.parentRef !== null;
    case "with_subagents":
      return (row.activeSubagents ?? 0) > 0 || (row.subagents ?? 0) > 0;
    case "with_pr":
      return Boolean(row.pr);
  }
}

export function rowMatchesFilters(
  row: RowT,
  filters: SessionFilters,
  nowS: number,
): boolean {
  const needle = filters.query.trim().toLowerCase();
  if (needle && !matchesQuery(row, needle)) return false;

  if (
    filters.hosts.length > 0 &&
    !(row.host && filters.hosts.includes(row.host.id))
  )
    return false;

  if (filters.harnesses.length > 0) {
    const rowHarness = row.harness.trim().toLowerCase();
    const wanted = filters.harnesses.some(
      (h) => h.trim().toLowerCase() === rowHarness,
    );
    if (!wanted) return false;
  }

  if (filters.states.length > 0) {
    const wanted = filters.states.some((state) =>
      state === "reply" ? needsReply(row) : row.state === state,
    );
    if (!wanted) return false;
  }

  if (filters.projects.length > 0) {
    const project = row.project?.trim() ?? "";
    if (!project || !filters.projects.includes(project)) {
      return false;
    }
  }

  if (filters.roles.length > 0) {
    if (!filters.roles.some((role) => matchesRole(row, role))) {
      return false;
    }
  }

  if (filters.range !== "all") {
    if (isRowWorking(row)) return true;
    const ts = row.lastActivity ?? row.runningSince;
    if (ts === null) return false;
    if (nowS - ts > RANGE_SECONDS[filters.range]) return false;
  }

  return true;
}

export function applySessionFilters(
  rows: readonly RowT[],
  filters: SessionFilters,
  selected: readonly string[],
  nowS: number,
): { rows: RowT[]; matchedCount: number; selectedOutsideFilter: number } {
  const active = hasActiveFilters(filters);
  const out: RowT[] = [];
  let matchedCount = 0;
  let selectedOutsideFilter = 0;
  for (const row of rows) {
    const matched = !active || rowMatchesFilters(row, filters, nowS);
    if (matched) {
      out.push(row);
      matchedCount += 1;
    } else if (
      row.source === "paseo" &&
      !row.host?.remote &&
      selected.includes(row.ref)
    ) {
      // Polling may change a selected row's state; keep every selected target visible.
      out.push(row);
      selectedOutsideFilter += 1;
    }
  }
  return { rows: out, matchedCount, selectedOutsideFilter };
}

function activityTimestamp(row: RowT): number {
  return row.lastActivity ?? row.runningSince ?? 0;
}

export function sortRows(rows: readonly RowT[], sort: SortMode): RowT[] {
  const copy = [...rows];
  if (sort === "recent") {
    return copy.sort(
      (a, b) =>
        activityTimestamp(b) - activityTimestamp(a) ||
        a.name.localeCompare(b.name),
    );
  }
  if (sort === "context") {
    return copy.sort((a, b) => {
      const pa = contextView(a).percent;
      const pb = contextView(b).percent;
      if (pa !== null && pb !== null && pa !== pb) return pb - pa;
      if (pa !== null && pb === null) return -1;
      if (pa === null && pb !== null) return 1;
      return (
        activityTimestamp(b) - activityTimestamp(a) ||
        a.name.localeCompare(b.name)
      );
    });
  }
  return copy.sort(
    (a, b) =>
      (b.lastActivity ?? 0) - (a.lastActivity ?? 0) ||
      a.name.localeCompare(b.name),
  );
}

function formatHarnessLabel(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower === "claude") return "Claude";
  if (lower === "codex") return "Codex";
  if (lower === "opencode") return "OpenCode";
  if (lower === "antigravity") return "Antigravity";
  return raw;
}

export function activeFilterChips(
  filters: SessionFilters,
  lang: Language = "en",
  hosts: readonly HostOption[] = [],
): ActiveChip[] {
  const chips: ActiveChip[] = [];
  const q = filters.query.trim();
  if (q) {
    chips.push({
      id: "query",
      kind: "query",
      value: q,
      label: t(lang, "filters.chipQuery", { q }),
    });
  }
  for (const id of filters.hosts) {
    chips.push({
      id: `host:${id}`,
      kind: "host",
      value: id,
      label: hosts.find((host) => host.id === id)?.label ?? id,
    });
  }
  for (const h of filters.harnesses) {
    chips.push({
      id: `harness:${h}`,
      kind: "harness",
      value: h,
      label: formatHarnessLabel(h),
    });
  }
  for (const s of filters.states) {
    chips.push({
      id: `state:${s}`,
      kind: "state",
      value: s,
      label: stateFilterLabel(s, lang),
    });
  }
  for (const p of filters.projects) {
    chips.push({
      id: `project:${p}`,
      kind: "project",
      value: p,
      label: p,
    });
  }
  for (const r of filters.roles) {
    chips.push({
      id: `role:${r}`,
      kind: "role",
      value: r,
      label: roleFilterLabel(r, lang),
    });
  }
  if (filters.range !== "all") {
    chips.push({
      id: `range:${filters.range}`,
      kind: "range",
      value: filters.range,
      label: t(lang, "filters.chipRange", {
        range: rangeLabel(filters.range, lang),
      }),
    });
  }
  return chips;
}

export function removeFilterChip(
  filters: SessionFilters,
  chip: Pick<ActiveChip, "kind" | "value">,
): SessionFilters {
  switch (chip.kind) {
    case "query":
      return { ...filters, query: "" };
    case "host":
      return {
        ...filters,
        hosts: filters.hosts.filter((id) => id !== chip.value),
      };
    case "harness":
      return {
        ...filters,
        harnesses: filters.harnesses.filter((h) => h !== chip.value),
      };
    case "state":
      return {
        ...filters,
        states: filters.states.filter((s) => s !== chip.value),
      };
    case "project":
      return {
        ...filters,
        projects: filters.projects.filter((p) => p !== chip.value),
      };
    case "role":
      return {
        ...filters,
        roles: filters.roles.filter((r) => r !== chip.value),
      };
    case "range":
      return { ...filters, range: "all" };
  }
}

export function clearSessionFilters(filters: SessionFilters): SessionFilters {
  return {
    ...DEFAULT_FILTERS,
    sort: filters.sort,
  };
}

const VALID_STATE_FILTERS = new Set<string>(STATE_FILTERS);

/** Parses a comma-separated `states` screen param into valid, unique StateFilter tokens. */
export function parseStateFilterParam(
  raw: string | undefined,
): StateFilter[] {
  if (!raw) return [];
  const seen = new Set<StateFilter>();
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (VALID_STATE_FILTERS.has(token)) {
      seen.add(token as StateFilter);
    }
  }
  return [...seen];
}
