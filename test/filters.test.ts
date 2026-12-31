import assert from "node:assert/strict";
import { test } from "node:test";
import type { RowT } from "../shared/cockpit";
import {
  DEFAULT_FILTERS,
  activeFilterChips,
  applySessionFilters,
  availableHarnesses,
  availableProjects,
  clearSessionFilters,
  countActiveFilters,
  filtersCriteriaEqual,
  hasActiveFilters,
  parseStateFilterParam,
  removeFilterChip,
  sortRows,
  toggleFilterValue,
  type SessionFilters,
} from "../client/filters";

const NOW_S = 1_800_000_000;

function makeRow(overrides: Partial<RowT> & { ref: string; name: string }): RowT {
  return {
    source: "paseo",
    harness: "claude",
    model: "claude-sonnet-4-6",
    context: { usedTokens: 50_000, maxTokens: 200_000 },
    project: "acme-web",
    workspace: "main",
    state: "idle",
    detail: null,
    runningSince: null,
    lastActivity: NOW_S - 3600,
    subagents: 0,
    activeSubagents: 0,
    parentRef: null,
    idleDays: null,
    ...overrides,
  };
}

const SAMPLE_ROWS: RowT[] = [
  makeRow({
    ref: "a1",
    name: "OAuth PKCE",
    harness: "claude",
    state: "waiting",
    project: "acme-web",
    branch: "feat/oauth-pkce",
    pr: { number: 142, state: "open" },
    model: "claude-sonnet-4-6",
    context: { usedTokens: 160_000, maxTokens: 200_000 }, // 80%
    lastActivity: NOW_S - 600,
    subagents: 2,
    activeSubagents: 1,
    summary: "Waiting for approval",
  }),
  makeRow({
    ref: "a2",
    name: "Retry backoff",
    harness: "codex",
    state: "working",
    project: "api-core",
    branch: "fix/retry-backoff",
    pr: { number: 89, state: "draft" },
    model: "gpt-5.4",
    context: { usedTokens: 90_000, maxTokens: 200_000 }, // 45%
    lastActivity: null,
    runningSince: NOW_S - 120,
    parentRef: "a1",
  }),
  makeRow({
    ref: "a3",
    name: "OpenAPI docs",
    harness: "opencode",
    state: "review",
    project: "docs-site",
    model: "glm-5.3",
    context: null,
    lastActivity: NOW_S - 3 * 86_400, // 3 days ago
    replyHint: { kind: "ok", label: "Ready: OK" },
  }),
  makeRow({
    ref: "a4",
    name: "Legacy cleanup",
    harness: "antigravity",
    state: "blocked",
    project: null,
    model: "gemini-2.5-pro",
    context: { usedTokens: 190_000, maxTokens: 200_000 }, // 95%
    lastActivity: NOW_S - 14 * 86_400, // 14 days ago
    detail: "quota exhausted",
  }),
];

test("combines dimensions with AND and multi-select values with OR", () => {
  const filters: SessionFilters = {
    ...DEFAULT_FILTERS,
    harnesses: ["claude", "codex"],
    states: ["waiting", "working"],
    projects: ["acme-web", "api-core"],
  };
  const result = applySessionFilters(SAMPLE_ROWS, filters, [], NOW_S);
  assert.deepEqual(
    result.rows.map((r) => r.ref),
    ["a1", "a2"],
  );
  assert.equal(result.matchedCount, 2);
  assert.equal(result.selectedOutsideFilter, 0);

  const narrowed = applySessionFilters(
    SAMPLE_ROWS,
    { ...filters, projects: ["api-core"] },
    [],
    NOW_S,
  );
  assert.deepEqual(
    narrowed.rows.map((r) => r.ref),
    ["a2"],
  );
});

test("search matches name, branch, model, summary, detail, harness, and PR number case-insensitively", () => {
  const search = (query: string) =>
    applySessionFilters(SAMPLE_ROWS, { ...DEFAULT_FILTERS, query }, [], NOW_S).rows.map(
      (r) => r.ref,
    );
  assert.deepEqual(search("PKCE"), ["a1"]);
  assert.deepEqual(search("fix/retry"), ["a2"]);
  assert.deepEqual(search("GLM-5"), ["a3"]);
  assert.deepEqual(search("EXHAUSTED"), ["a4"]);
  assert.deepEqual(search("approval"), ["a1"]);
  assert.deepEqual(search("#142"), ["a1"]);
  assert.deepEqual(search("142"), ["a1"]);
  assert.deepEqual(search("89"), ["a2"]);
  assert.deepEqual(search("antigravity"), ["a4"]);
  assert.deepEqual(search("no-such-match"), []);
});

test("state reply includes waiting rows and settled rows with replyHint", () => {
  const res = applySessionFilters(
    SAMPLE_ROWS,
    { ...DEFAULT_FILTERS, states: ["reply"] },
    [],
    NOW_S,
  );
  assert.deepEqual(
    res.rows.map((r) => r.ref),
    ["a1", "a3"],
  );
});

test("role filter supports root, subagent, with_subagents, and with_pr", () => {
  const byRole = (roles: SessionFilters["roles"]) =>
    applySessionFilters(SAMPLE_ROWS, { ...DEFAULT_FILTERS, roles }, [], NOW_S).rows.map(
      (r) => r.ref,
    );
  assert.deepEqual(byRole(["root"]), ["a1", "a3", "a4"]);
  assert.deepEqual(byRole(["subagent"]), ["a2"]);
  assert.deepEqual(byRole(["with_subagents"]), ["a1"]);
  assert.deepEqual(byRole(["with_pr"]), ["a1", "a2"]);
  assert.deepEqual(byRole(["subagent", "with_subagents"]), ["a1", "a2"]);
});

test("time range keeps working sessions without lastActivity and filters stale ones", () => {
  const r24 = applySessionFilters(
    SAMPLE_ROWS,
    { ...DEFAULT_FILTERS, range: "24h" },
    [],
    NOW_S,
  );
  assert.deepEqual(
    r24.rows.map((r) => r.ref),
    ["a1", "a2"],
  );

  const r7 = applySessionFilters(
    SAMPLE_ROWS,
    { ...DEFAULT_FILTERS, range: "7d" },
    [],
    NOW_S,
  );
  assert.deepEqual(
    r7.rows.map((r) => r.ref),
    ["a1", "a2", "a3"],
  );

  const activeParent = makeRow({
    ref: "a5",
    name: "Idle parent with active child",
    state: "idle",
    activeSubagents: 1,
    lastActivity: null,
  });
  const keepParent = applySessionFilters(
    [activeParent],
    { ...DEFAULT_FILTERS, range: "24h" },
    [],
    NOW_S,
  );
  assert.deepEqual(
    keepParent.rows.map((r) => r.ref),
    ["a5"],
  );
});

test("selected sessions stay visible and counted when polling moves them outside filter", () => {
  const res = applySessionFilters(
    SAMPLE_ROWS,
    { ...DEFAULT_FILTERS, harnesses: ["claude"] },
    ["a4"],
    NOW_S,
  );
  assert.deepEqual(
    res.rows.map((r) => r.ref),
    ["a1", "a4"],
  );
  assert.equal(res.matchedCount, 1);
  assert.equal(res.selectedOutsideFilter, 1);
});

test("sortRows sorts recent descending and context percentage descending with unknown last", () => {
  assert.deepEqual(
    sortRows(SAMPLE_ROWS, "recent").map((r) => r.ref),
    ["a2", "a1", "a3", "a4"],
  );
  assert.deepEqual(
    sortRows(SAMPLE_ROWS, "context").map((r) => r.ref),
    ["a4", "a1", "a2", "a3"],
  );
});

test("availableHarnesses, availableProjects, chips, remove, and clear behave cleanly", () => {
  assert.deepEqual(availableHarnesses(SAMPLE_ROWS, ["custom"]), [
    "claude",
    "codex",
    "opencode",
    "antigravity",
    "custom",
  ]);
  assert.deepEqual(availableHarnesses([]), [
    "claude",
    "codex",
    "opencode",
    "antigravity",
  ]);
  assert.deepEqual(availableProjects(SAMPLE_ROWS, ["archived-proj"]), [
    "acme-web",
    "api-core",
    "archived-proj",
    "docs-site",
  ]);

  const filters: SessionFilters = {
    query: "auth",
    hosts: ["srv_a"],
    harnesses: ["claude"],
    states: ["reply"],
    projects: ["acme-web"],
    roles: ["with_pr"],
    range: "7d",
    sort: "context",
  };
  assert.equal(hasActiveFilters(filters), true);
  assert.equal(countActiveFilters(filters), 7);
  assert.equal(hasActiveFilters({ ...DEFAULT_FILTERS, sort: "context" }), false);
  assert.equal(
    filtersCriteriaEqual(DEFAULT_FILTERS, { ...DEFAULT_FILTERS, sort: "recent" }),
    true,
  );
  assert.equal(
    filtersCriteriaEqual(DEFAULT_FILTERS, { ...DEFAULT_FILTERS, query: "x" }),
    false,
  );

  const chips = activeFilterChips(filters, "en");
  assert.equal(chips.length, 7);
  assert.equal(
    chips.some((c) => c.kind === "host" && c.value === "srv_a"),
    true,
  );
  const withoutProject = removeFilterChip(
    filters,
    chips.find((c) => c.kind === "project")!,
  );
  assert.deepEqual(withoutProject.projects, []);

  const cleared = clearSessionFilters(filters);
  assert.equal(hasActiveFilters(cleared), false);
  assert.equal(cleared.sort, "context");

  assert.deepEqual(toggleFilterValue(["claude"], "codex"), ["claude", "codex"]);
  assert.deepEqual(toggleFilterValue(["claude", "codex"], "claude"), ["codex"]);
});

test("parseStateFilterParam parses valid unique state tokens and ignores invalid input", () => {
  assert.deepEqual(parseStateFilterParam(undefined), []);
  assert.deepEqual(parseStateFilterParam(""), []);
  assert.deepEqual(parseStateFilterParam("working"), ["working"]);
  assert.deepEqual(
    parseStateFilterParam(" waiting, blocked , error, blocked, bogus "),
    ["waiting", "blocked", "error"],
  );
  assert.deepEqual(parseStateFilterParam("reply,idle,dead"), [
    "reply",
    "idle",
    "dead",
  ]);
});
