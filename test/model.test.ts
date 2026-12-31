import assert from "node:assert/strict";
import { test } from "node:test";
import type { HarnessQuotaT, HarnessSizeT, RowT } from "../shared/cockpit";
import { HARNESS_BRANDS, resolveHarnessBrand } from "../client/harness-logos";
import {
  ageLabel,
  contextView,
  formatContextMillions,
  sessionSettingsLabel,
  attentionSummary,
  durationLabel,
  formatBytes,
  formatTokens,
  gitView,
  groupRows,
  harnessActivityView,
  harnessColumnsForWidth,
  harnessSizeLine,
  metaLabel,
  needsReply,
  quotaView,
  recentResumeHistory,
  selectSessionRefs,
  shortSessionPath,
  sidebarSessionCounts,
  sourceNote,
  subagentsLabel,
  timeLabel,
  visibleSessionRows,
} from "../client/model";

const row = (over: Partial<RowT> = {}): RowT => ({
  source: "paseo",
  ref: "a",
  name: "a",
  harness: "claude",
  model: "opus",
  project: "p",
  workspace: "w",
  state: "idle",
  detail: null,
  runningSince: null,
  lastActivity: null,
  subagents: 0,
  parentRef: null,
  idleDays: null,
  ...over,
});

test("selection presets replace groups using only selectable Paseo states", () => {
  const rows = [
    row({ ref: "idle" }),
    row({ ref: "review", state: "review" }),
    row({ ref: "waiting", state: "waiting" }),
    row({ ref: "quota", state: "blocked" }),
    row({ ref: "error", state: "error" }),
    row({ ref: "working", state: "working" }),
    row({ ref: "readonly", source: "tmux" }),
  ];
  assert.deepEqual(selectSessionRefs(rows, "all"), [
    "idle",
    "review",
    "waiting",
    "quota",
    "error",
    "working",
  ]);
  assert.deepEqual(selectSessionRefs(rows, "review"), ["review"]);
  assert.deepEqual(selectSessionRefs(rows, "idle"), ["idle"]);
  assert.deepEqual(selectSessionRefs(rows, "waiting"), ["waiting"]);
  assert.deepEqual(selectSessionRefs(rows, "blocked"), ["quota"]);
  assert.deepEqual(selectSessionRefs([], "all"), []);
});

test("selection presets deduplicate without silently truncating oversized groups", () => {
  const rows = Array.from({ length: 31 }, (_, i) => row({ ref: String(i) }));
  assert.equal(selectSessionRefs([...rows, rows[0]], "all").length, 31);
});

test("rows are grouped in the fixed order and empty sections disappear", () => {
  const sections = groupRows([
    row({ ref: "1", state: "idle" }),
    row({ ref: "6", state: "review" }),
    row({ ref: "2", state: "error" }),
    row({ ref: "3", state: "blocked" }),
    row({ ref: "4", state: "waiting" }),
    row({ ref: "5", state: "dead", source: "tmux" }),
  ]);
  assert.deepEqual(
    sections.map((s) => s.title),
    [
      "Needs input",
      "Blocked & errors",
      "To review",
      "Finished",
      "No agent",
    ],
  );
  assert.deepEqual(
    groupRows(
      [
        row({ ref: "1", state: "idle" }),
        row({ ref: "4", state: "waiting" }),
      ],
      "es",
    ).map((s) => s.title),
    ["Necesita datos", "Terminado"],
  );
  assert.deepEqual(sections[1].rows.map((r) => r.ref).sort(), ["2", "3"]);
  assert.deepEqual(groupRows([]), []);
});

test("inside a section the most recently active comes first", () => {
  const s = groupRows([
    row({ ref: "old", lastActivity: 10 }),
    row({ ref: "new", lastActivity: 99 }),
    row({ ref: "none" }),
  ]);
  assert.deepEqual(
    s[0].rows.map((r) => r.ref),
    ["new", "old", "none"],
  );
});

test("attention precedes running work and counts only waiting, error and quota states", () => {
  const rows = [
    row({ ref: "working", state: "working" }),
    row({ ref: "error", state: "error" }),
    row({ ref: "waiting", state: "waiting", detail: "pide permiso" }),
    row({ ref: "finished", state: "review", detail: "turno terminado" }),
    row({ ref: "quota", state: "blocked" }),
    row({ ref: "idle", state: "idle" }),
    row({ ref: "dead", source: "tmux", state: "dead" }),
  ];
  assert.deepEqual(attentionSummary(rows), {
    total: 3,
    waiting: 1,
    errors: 1,
    blocked: 1,
  });
  assert.deepEqual(
    groupRows(rows).map((section) => section.key),
    ["waiting", "problems", "working", "review", "idle", "dead"],
  );
  assert.deepEqual(
    visibleSessionRows(rows, true, []).map((item) => item.ref),
    ["error", "waiting", "quota"],
  );
  assert.deepEqual(visibleSessionRows(rows, false, []), rows);
  assert.deepEqual(attentionSummary([]), {
    total: 0,
    waiting: 0,
    errors: 0,
    blocked: 0,
  });
});

test("attention focus retains selected Paseo rows when polling changes their state", () => {
  const rows = [
    row({ ref: "selected", state: "working" }),
    row({ ref: "idle", state: "idle" }),
    row({ ref: "tmux", source: "tmux", state: "dead" }),
  ];
  assert.deepEqual(
    visibleSessionRows(rows, true, ["selected", "tmux"]).map(
      (item) => item.ref,
    ),
    ["selected"],
  );
  assert.deepEqual(visibleSessionRows(rows, true, []), []);
  assert.deepEqual(
    rows.map((item) => item.ref),
    ["selected", "idle", "tmux"],
  );
});

test("quota focus excludes ordinary errors and retains selected sessions after recovery", () => {
  const rows = [
    row({ ref: "quota", state: "blocked" }),
    row({ ref: "error", state: "error" }),
    row({ ref: "recovered", state: "idle" }),
    row({ ref: "waiting", state: "waiting" }),
  ];
  assert.deepEqual(
    visibleSessionRows(rows, "blocked", []).map((item) => item.ref),
    ["quota"],
  );
  assert.deepEqual(
    visibleSessionRows(rows, "blocked", ["recovered"]).map((item) => item.ref),
    ["quota", "recovered"],
  );
  assert.deepEqual(visibleSessionRows(rows, false, []), rows);
  assert.deepEqual(visibleSessionRows([], "blocked", []), []);
});

test("grouping 200 rows is quick", () => {
  const rows = Array.from({ length: 200 }, (_, i) =>
    row({
      ref: String(i),
      name: `n${i}`,
      state: i % 2 ? "idle" : "working",
      lastActivity: i,
    }),
  );
  const t = performance.now();
  groupRows(rows);
  assert.ok(performance.now() - t < 1000);
});

test("ages never go negative and read in the right unit", () => {
  assert.equal(ageLabel(-600), "now");
  assert.equal(ageLabel(30), "now");
  assert.equal(ageLabel(5 * 60), "5m ago");
  assert.equal(ageLabel(4 * 3600 + 10), "4h ago");
  assert.equal(ageLabel(3 * 86400), "3d ago");
  assert.equal(ageLabel(5 * 60, "es"), "hace 5 min");
  assert.equal(durationLabel(-5), "<1 min");
  assert.equal(durationLabel(3 * 3600 + 5 * 60), "3 h 05 min");
});

test("time label: working shows time running, idle shows 'stopped', tmux has no start time", () => {
  assert.equal(
    timeLabel(row({ state: "working", runningSince: 1000 }), 1000 + 720),
    "working for 12 min",
  );
  assert.equal(
    timeLabel(row({ state: "idle", lastActivity: 1000 }), 1000 + 7200),
    "stopped 2h ago",
  );
  assert.equal(
    timeLabel(row({ source: "tmux", state: "dead", idleDays: 3 }), 0),
    "3 d idle",
  );
  assert.equal(timeLabel(row(), 0), "—");
  assert.equal(
    timeLabel(row({ state: "idle", lastActivity: 1000 }), 1000 + 7200, "es"),
    "parada hace 2 h",
  );
});

test("meta line puts dashes where fields are missing; subagents pluralise", () => {
  assert.equal(
    metaLabel(row({ model: null, project: null, workspace: null })),
    "claude · - · -",
  );
  assert.equal(
    metaLabel(row({ project: "p", workspace: null })),
    "claude · opus · p",
  );
  assert.equal(subagentsLabel(row({ subagents: 0 })), "0 subagents");
  assert.equal(subagentsLabel(row({ subagents: null })), null);
  assert.equal(subagentsLabel(row({ subagents: 1 })), "1 subagent");
  assert.equal(subagentsLabel(row({ subagents: 3 })), "3 subagents");
  assert.equal(subagentsLabel(row({ subagents: 1 }), "es"), "1 subagente");
});

test("number formats", () => {
  assert.equal(formatTokens(950), "950");
  assert.equal(formatTokens(34_000), "34k");
  assert.equal(formatTokens(2_500_000), "2.5M");
  assert.equal(formatTokens(6_824_913_146), "6.8G");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(7022), "6.9 kB");
});

test("a failed source reads 'unknown' with its reason and age", () => {
  assert.equal(sourceNote({ status: "ok" }), null);
  assert.equal(
    sourceNote({ status: "unknown", detail: "no snapshot" }),
    "unknown: no snapshot",
  );
  assert.equal(
    sourceNote({
      status: "unknown",
      detail: "stale snapshot",
      ageSeconds: 4 * 3600,
    }),
    "unknown: stale snapshot · 4h ago",
  );
  assert.equal(sourceNote({ status: "disabled" }), null);
});

const win = (n: number) => ({
  input: n,
  output: n,
  cache_read: n,
  cache_write: n,
  messages: n,
});
const quota = (over: Partial<HarnessQuotaT> = {}): HarnessQuotaT => ({
  harness: "claude",
  status: "ok",
  detail: "",
  dataUntil: 1,
  windows: { "1d": win(1), "7d": win(2), "30d": win(3) },
  ...over,
});

test("claude shows tokens only and says it is not the plan percentage", () => {
  const v = quotaView(quota(), 60);
  assert.deepEqual(
    v.lines.map((l) => l.label),
    ["1d", "7d", "30d"],
  );
  assert.match(v.note ?? "", /not plan %/);
  assert.equal(v.dimmed, false);
});

test("opencode and antigravity say there is no limit to read; antigravity shows why it is unknown", () => {
  assert.match(
    quotaView(quota({ harness: "opencode" }), 60).note ?? "",
    /no queryable limit/,
  );
  assert.match(
    quotaView(quota({ harness: "antigravity" }), 60).note ?? "",
    /no queryable limit/,
  );
  const ag = quotaView(
    quota({
      harness: "antigravity",
      status: "unknown",
      detail: "no token counters or quota in ~/.gemini",
      windows: null,
    }),
    60,
  );
  assert.deepEqual(ag.lines, []);
  assert.match(ag.note ?? "", /^unknown: no token counters/);
});

test("a stale snapshot dims the numbers and states its age", () => {
  const v = quotaView(
    quota({ status: "unknown", detail: "stale snapshot" }),
    4 * 3600,
  );
  assert.equal(v.dimmed, true);
  assert.equal(v.lines.length, 3);
  assert.equal(v.note, "unknown: stale snapshot · 4h ago");
});

test("no money anywhere in the quota view", () => {
  const v = quotaView(quota(), 60);
  assert.doesNotMatch(JSON.stringify(v), /USD|€|\$|cost/i);
});

test("harness size: opencode zero hooks is '0 (no hooks)', a failed harness says why", () => {
  const base: HarnessSizeT = {
    harness: "opencode",
    status: "ok",
    instructionsFile: "AGENTS.md",
    instructionsBytes: 4939,
    skills: 35,
    hooks: 0,
    hooksSupported: false,
  };
  assert.equal(
    harnessSizeLine(base),
    "AGENTS.md 4.8 kB · 35 skills · 0 (no hooks)",
  );
  assert.equal(
    harnessSizeLine(base, "es"),
    "AGENTS.md 4.8 kB · 35 skills · 0 (sin hooks)",
  );
  const down: HarnessSizeT = {
    ...base,
    status: "unknown",
    detail: "missing instructions file",
    instructionsBytes: null,
    skills: null,
    hooks: null,
  };
  assert.equal(
    harnessSizeLine(down),
    "unknown: missing instructions file",
  );
  const partial = {
    ...base,
    status: "unknown" as const,
    detail: "cannot count hooks",
    hooks: null,
    hooksSupported: true,
  };
  assert.match(
    harnessSizeLine(partial),
    /partial: cannot count hooks/,
  );
  assert.equal(
    harnessSizeLine({
      ...base,
      status: "absent",
      detail: "not installed",
      instructionsBytes: null,
      skills: null,
      hooks: null,
    }),
    "not installed",
  );
  assert.equal(
    harnessSizeLine({
      ...base,
      status: "ok",
      instructionsBytes: null,
      skills: 0,
      hooks: 0,
    }),
    "AGENTS.md — · 0 skills · 0 (no hooks)",
  );
});

test("context display uses effective window and preserves overfull percentage while bounding progress", () => {
  const v = contextView(
    row({ context: { usedTokens: 182990, maxTokens: 475000 } }),
  );
  assert.match(v.label, /182,990 \/ 475,000 tokens/);
  assert.match(v.label, /38\.5% used/);
  assert.equal(v.maxMillions, "0.5M");
  const over = contextView(
    row({ context: { usedTokens: 250000, maxTokens: 200000 } }),
  );
  assert.match(over.label, /125% used/);
  assert.equal(over.progress, 100);
  assert.equal(over.maxMillions, "0.2M");
  const compacted = contextView(
    row({ context: { usedTokens: 80000, maxTokens: 200000 } }),
  );
  assert.equal(compacted.percent, 40);
  assert.equal(formatContextMillions(1_000_000), "1M");
  assert.equal(formatContextMillions(272_000), "0.3M");
  const es = contextView(
    row({ context: { usedTokens: 182990, maxTokens: 475000 } }),
    "es",
  );
  assert.match(es.label, /38,5 % usado/);
});

test("context distinguishes unknown values from real zero and accepts legacy rows", () => {
  assert.equal(contextView(row()).label, "Context: unavailable");
  const zero = contextView(
    row({ context: { usedTokens: 0, maxTokens: 1000000 } }),
  );
  assert.equal(zero.percent, 0);
  assert.match(zero.label, /0% used/);
  for (const context of [
    { usedTokens: 50, maxTokens: null },
    { usedTokens: null, maxTokens: 200000 },
    { usedTokens: NaN, maxTokens: Infinity },
    { usedTokens: -1, maxTokens: 0 },
  ]) {
    const v = contextView(row({ context }));
    assert.equal(v.percent, null);
    assert.equal(v.progress, null);
    assert.ok(!v.label.includes("%"));
    assert.ok(!v.label.includes("NaN"));
    assert.ok(!v.label.includes("Infinity"));
  }
  assert.equal(sessionSettingsLabel(row()), null);
  assert.equal(
    sessionSettingsLabel(row({ thinking: "high", mode: "auto" })),
    "Reasoning: high · Mode: auto",
  );
  assert.equal(
    sessionSettingsLabel(row({ thinking: "high", mode: "auto" }), "es"),
    "Razonamiento: alto · Modo: auto",
  );
});

test("session paths shorten home and long worktree paths without changing the directory tail", () => {
  assert.equal(
    shortSessionPath("/home/dev/workspace/projects/sample-app"),
    "~/workspace/projects/sample-app",
  );
  assert.equal(
    shortSessionPath(
      "/home/dev/.worktrees/workspace/cockpit-session-context",
    ),
    "…/cockpit-session-context",
  );
  assert.equal(
    shortSessionPath("/Users/dev/projects/app/"),
    "~/projects/app",
  );
  assert.equal(shortSessionPath("/"), "/");
  assert.equal(
    shortSessionPath(
      "/srv/projects/a-directory-name-that-is-longer-than-one-line",
    ),
    "…/a-directory-name-that-is-longer-than-one-line",
  );
});

test("harnessActivityView summarizes sessions, states, subagents, models and last activity per harness", () => {
  const rows = [
    row({
      ref: "c1",
      harness: "claude",
      model: "claude-opus-4-7",
      state: "working",
      activeSubagents: 2,
      lastActivity: 900,
      context: { usedTokens: 122_000, maxTokens: 200_000 },
    }),
    row({
      ref: "c2",
      harness: "claude",
      model: "claude-sonnet-4-6",
      state: "review",
      lastActivity: 950,
      context: { usedTokens: 80_000, maxTokens: 200_000 },
    }),
    row({
      ref: "x1",
      harness: "codex",
      model: "gpt-5.4",
      state: "idle",
      lastActivity: 700,
    }),
  ];
  assert.deepEqual(harnessActivityView(rows, "claude", 1000), {
    sessionsLine:
      "2 sessions (1 running · 1 to review) · 2 active subagents",
    modelsLine: "Models: Opus 4.7, Sonnet 4.6 · Max context: 61%",
    lastActivityLine: "Activity: running now",
  });
  assert.deepEqual(harnessActivityView(rows, "codex", 1000), {
    sessionsLine: "1 session (1 finished)",
    modelsLine: "Models: GPT-5.4",
    lastActivityLine: "Last activity: 5m ago",
  });
  assert.deepEqual(harnessActivityView(rows, "opencode", 1000), {
    sessionsLine: "0 active sessions",
    modelsLine: null,
    lastActivityLine: null,
  });
  assert.deepEqual(harnessActivityView([], "opencode", 1000, "unknown"), {
    sessionsLine: "Sessions: no Paseo data",
    modelsLine: null,
    lastActivityLine: null,
  });
  assert.deepEqual(
    harnessActivityView(
      [
        row({
          ref: "a1",
          harness: "antigravity",
          model: null,
          state: "idle",
          activeSubagents: 1,
          lastActivity: null,
        }),
        row({
          ref: "a2",
          harness: "antigravity",
          model: "gemini-2.5-pro",
          state: "idle",
          lastActivity: 1200,
        }),
        row({
          ref: "a3",
          harness: "antigravity",
          model: "gemini-2.5-pro",
          state: "idle",
          lastActivity: null,
        }),
      ],
      "antigravity",
      1000,
      "unknown",
    ),
    {
      sessionsLine:
        "3 sessions (3 finished) · 1 active subagent · partial list",
      modelsLine: "Models: gemini-2.5-pro",
      lastActivityLine: "Last activity: now",
    },
  );
});

test("resolveHarnessBrand maps all four harnesses to colored PNG marks and brand hues", () => {
  for (const h of ["claude", "codex", "opencode", "antigravity"] as const) {
    const brand = resolveHarnessBrand(h);
    assert.ok(brand);
    assert.equal(brand.key, h);
    assert.match(brand.color, /^#[0-9A-Fa-f]{6}$/);
    assert.match(brand.uri, /^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
    assert.equal(brand, HARNESS_BRANDS[h]);
  }
  assert.equal(resolveHarnessBrand("unknown-provider"), null);
});

test("sidebarSessionCounts groups blocked, review, working and idle sessions in sidebar order", () => {
  const counts = sidebarSessionCounts([
    row({ ref: "1", state: "blocked" }),
    row({ ref: "2", state: "waiting" }),
    row({ ref: "3", state: "error" }),
    row({ ref: "4", state: "review", replyHint: { kind: "ok", label: "Ready: OK" } }),
    row({ ref: "5", state: "working" }),
    row({ ref: "6", state: "idle", activeSubagents: 1 }),
    row({ ref: "7", state: "idle" }),
  ]);
  assert.equal(counts.total, 7);
  assert.equal(counts.blocked, 3);
  assert.equal(counts.review, 1);
  assert.equal(counts.working, 2);
  assert.equal(counts.reply, 2);
  assert.equal(counts.idle, 1);
  assert.deepEqual(
    counts.items.map((item) => [item.kind, item.count]),
    [
      ["blocked", 3],
      ["review", 1],
      ["working", 2],
      ["idle", 1],
    ],
  );
  assert.equal(
    counts.accessibilityLabel,
    "3 blocked, 1 waiting review, 2 running, 1 finished",
  );
});

test("gitView drops the owner and maps PR state to icon and tone", () => {
  assert.deepEqual(
    gitView(
      row({
        githubRepo: "owner/repo",
        branch: "feat/x",
        pr: { number: 7, state: "merged" },
      }),
    ),
    {
      repo: "repo",
      branch: "feat/x",
      pr: {
        label: "#7",
        icon: "GitMerge",
        tone: "accent",
        accessibilityLabel: "PR #7 merged",
      },
    },
  );
  assert.deepEqual(gitView(row({ githubRepo: "owner/repo" })), {
    repo: "repo",
    branch: null,
    pr: null,
  });
});

test("needsReply, reply preset and reply filter include waiting and replyHint sessions", () => {
  const rows = [
    row({ ref: "plain-idle", state: "idle" }),
    row({
      ref: "ask-idle",
      state: "idle",
      replyHint: { kind: "question", label: "Pregunta" },
    }),
    row({
      ref: "ok-review",
      state: "review",
      replyHint: { kind: "ok", label: "Listo: OK" },
    }),
    row({ ref: "perm", state: "waiting", detail: "pide permiso" }),
    row({ ref: "quota", state: "blocked" }),
  ];
  assert.equal(needsReply(rows[0]), false);
  assert.equal(needsReply(rows[1]), true);
  assert.equal(needsReply(rows[2]), true);
  assert.equal(needsReply(rows[3]), true);
  assert.deepEqual(selectSessionRefs(rows, "reply"), [
    "ask-idle",
    "ok-review",
    "perm",
  ]);
  assert.deepEqual(
    visibleSessionRows(rows, "reply", ["plain-idle"]).map((r) => r.ref),
    ["plain-idle", "ask-idle", "ok-review", "perm"],
  );
});

test("harnessColumnsForWidth selects 4/2/1 columns from measured content width", () => {
  assert.equal(harnessColumnsForWidth(1366, false), 4);
  assert.equal(harnessColumnsForWidth(1040, false), 4);
  assert.equal(harnessColumnsForWidth(1039, false), 2);
  assert.equal(harnessColumnsForWidth(661, false), 2);
  assert.equal(harnessColumnsForWidth(580, false), 2);
  assert.equal(harnessColumnsForWidth(579, false), 1);
  assert.equal(harnessColumnsForWidth(405, false), 1);
  assert.equal(harnessColumnsForWidth(1366, true), 1);
});
