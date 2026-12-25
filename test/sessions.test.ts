import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createQuotaNoticeReader,
  listPaseoRows,
  PARENT_LABEL,
  QUOTA_ERROR,
} from "../server/sessions";
import {
  agent,
  entry,
  NOW_MS,
  NOW_S,
  paseoFailing,
  paseoHanging,
  paseoWith,
} from "./helpers";

const list = (entries: unknown[], extra: Record<string, unknown> = {}) =>
  listPaseoRows(paseoWith(entries), { nowMs: NOW_MS, ...extra });

test("every agent state maps to one row state", async () => {
  const { rows, source } = await list([
    entry("working", {
      status: "running",
      activeTurn: { startedAt: new Date(NOW_MS - 90_000).toISOString() },
    }),
    entry("starting", { status: "initializing" }),
    entry("perm", { pendingPermissions: [{ id: "p" }] }),
    entry("finished", { attentionReason: "finished" }),
    entry("unread", { requiresAttention: true }),
    entry("idle"),
    entry("err", { status: "error", lastError: "boom" }),
    entry("err2", { attentionReason: "error" }),
    entry("limit", { status: "error", lastError: "Usage limit reached" }),
  ]);
  const state = Object.fromEntries(rows.map((r) => [r.ref, r.state]));
  assert.deepEqual(state, {
    working: "working",
    starting: "working",
    perm: "waiting",
    finished: "review",
    unread: "review",
    idle: "idle",
    err: "error",
    err2: "error",
    limit: "blocked",
  });
  assert.equal(source.status, "ok");
  const finished = rows.find((row) => row.ref === "finished");
  assert.equal(finished?.state, "review");
  assert.equal(finished?.detail, "turn finished");
  assert.equal(rows.find((r) => r.ref === "working")?.runningSince, NOW_S - 90);
});

test("an error without quota text stays error; quota text makes it blocked", async () => {
  const { rows } = await list([
    entry("a", { status: "error", lastError: "ECONNRESET talking to the API" }),
    entry("b", { status: "error", lastError: "429 Too Many Requests" }),
    entry("c", { status: "error", lastError: "Rate limit exceeded" }),
  ]);
  assert.deepEqual(
    rows.map((r) => r.state),
    ["error", "blocked", "blocked"],
  );
});

test("QUOTA_ERROR: documented false positives and negatives", () => {
  assert.equal(
    QUOTA_ERROR.test("the file quota.py not found"),
    false,
    "a file name is not a quota error",
  );
  assert.equal(QUOTA_ERROR.test("port 4290 refused"), false);
  assert.equal(QUOTA_ERROR.test("monthly quota exceeded"), true);
  // Accepted false positive: any text that says "limit exceeded" reads as quota.
  assert.equal(QUOTA_ERROR.test("limit exceeded in loop"), true);
});

test("non-archived closed agents are included while archived agents are left out", async () => {
  const { rows } = await list([
    entry("live"),
    entry("unloaded", { status: "closed" }),
    entry("unloaded-review", {
      status: "closed",
      requiresAttention: true,
      attentionReason: "finished",
    }),
    entry("arch", { archivedAt: new Date(NOW_MS).toISOString() }),
    entry("arch-closed", {
      status: "closed",
      archivedAt: new Date(NOW_MS).toISOString(),
    }),
  ]);
  assert.deepEqual(
    rows.map((r) => [r.ref, r.state]),
    [
      ["live", "idle"],
      ["unloaded", "idle"],
      ["unloaded-review", "review"],
    ],
  );
});

test("subagents are hidden from the session list and counted under their parent", async () => {
  const child = (id: string, parent: string, extra = {}) =>
    entry(id, { labels: { [PARENT_LABEL]: parent }, ...extra });
  const { rows } = await list([
    entry("P"),
    child("c1", "P"),
    child("c2", "P"),
    child("gc1", "c1"),
    child("c3", "P", { archivedAt: new Date(NOW_MS).toISOString() }),
    child("orphan", "missing"),
    child("self", "self"),
    child("cycleA", "cycleB"),
    child("cycleB", "cycleA"),
    entry("plain"),
  ]);
  const byRef = Object.fromEntries(rows.map((r) => [r.ref, r]));
  assert.deepEqual(
    rows.map((r) => r.ref),
    ["P", "orphan", "self", "cycleA", "cycleB", "plain"],
  );
  assert.equal(byRef.P.subagents, 3);
  assert.equal(byRef.plain.subagents, 0);
  assert.equal(byRef.orphan.subagents, 0);
  assert.equal(byRef.orphan.parentRef, "missing");
  assert.equal(
    byRef.self.parentRef,
    null,
    "an agent that names itself as parent is a plain session",
  );
});

test("fields: harness from the provider, dashes for what is missing, plain text details", async () => {
  const { rows } = await list([
    entry(
      "x",
      { provider: "codex/gpt-5.5", model: null, title: "" },
      { projectName: "p", workspaceName: undefined as unknown as string },
    ),
    entry("y", { provider: "weird", status: "running" }),
    entry("z", {
      status: "error",
      lastError: `<script>alert(1)</script> ${"é".repeat(5000)}`,
    }),
  ]);
  const [x, y, z] = rows;
  assert.equal(x.harness, "codex");
  assert.equal(x.model, null);
  assert.equal(x.name, "x");
  assert.equal(x.workspace, null);
  assert.equal(y.harness, "weird");
  assert.equal(
    y.runningSince,
    null,
    "a running agent without activeTurn has no start time",
  );
  assert.ok((z.detail ?? "").length <= 120);
  assert.match(z.detail ?? "", /^<script>/, "text stays literal");
});

test("a start time in the future never gives a negative duration", async () => {
  const { rows } = await list([
    entry("f", {
      status: "running",
      activeTurn: { startedAt: new Date(NOW_MS + 600_000).toISOString() },
    }),
  ]);
  assert.equal(rows[0].runningSince, NOW_S);
});

test("paseo down: one unknown source with a reason, no rows", async () => {
  for (const [error, reason] of [
    [
      Object.assign(new Error("connect ECONNREFUSED"), {
        code: "ECONNREFUSED",
      }),
      "unreachable",
    ],
    [new Error("401 Unauthorized"), "unauthenticated"],
    [new Error("weird"), "Paseo error"],
  ] as const) {
    const result = await listPaseoRows(paseoFailing(error), { nowMs: NOW_MS });
    assert.deepEqual(result, {
      rows: [],
      source: { status: "unknown", detail: reason },
    });
  }
  const slow = await listPaseoRows(paseoHanging, {
    nowMs: NOW_MS,
    timeoutMs: 20,
  });
  assert.equal(slow.source.detail, "timeout");
});

test("an empty list is ok and different from a failure", async () => {
  const result = await list([]);
  assert.deepEqual(result, { rows: [], source: { status: "ok" } });
});

test("a paginated list is flagged incomplete instead of passed off as the total", async () => {
  const result = await listPaseoRows(
    paseoWith([entry("a")], { hasMore: true }),
    { nowMs: NOW_MS },
  );
  assert.equal(result.source.status, "unknown");
  assert.equal(result.source.detail, "incomplete list");
  assert.equal(result.rows.length, 1);
});

test("unreadable entries are counted, not dropped silently", async () => {
  const result = await list([entry("ok"), { agent: { nope: true } }, "junk"]);
  assert.equal(result.rows.length, 1);
  assert.equal(result.source.detail, "2 unreadable entries");
});

test("agent() helper builds a plain idle agent", () => {
  assert.equal(agent("q").status, "idle");
});

test("a stale attentionReason 'error' does not outvote a run under way or a recovered agent's silence", async () => {
  const { rows } = await list([
    entry("run", {
      status: "running",
      attentionReason: "error",
      lastError: "old boom",
    }),
    entry("init", { status: "initializing", attentionReason: "error" }),
    entry("still", {
      status: "idle",
      attentionReason: "error",
      lastError: "boom",
    }),
    entry("real", { status: "error", lastError: "boom" }),
  ]);
  assert.deepEqual(
    rows.map((r) => r.state),
    ["working", "working", "error", "error"],
  );
});

test("QUOTA_ERROR also knows 'hit your limit' and insufficient_quota", () => {
  assert.equal(QUOTA_ERROR.test("You've hit your limit · resets 9pm"), true);
  assert.equal(QUOTA_ERROR.test("insufficient_quota"), true);
});

const notice = "You've hit your session limit · resets 11:50pm (Europe/Madrid)";
const timelineItem = (type: string, text = "") => ({ item: { type, text } });

function noticeFixture(entries = [entry("quota")]) {
  let tail: unknown[] = [timelineItem("assistant_message", notice)];
  let reads = 0;
  const paseo = paseoWith(entries);
  paseo.agents.ref = () => ({
    timeline: {
      refetch: async () => {
        reads++;
        return { entries: tail };
      },
    },
  });
  const quotaNotice = createQuotaNoticeReader(paseo);
  return {
    paseo,
    quotaNotice,
    reads: () => reads,
    setTail: (next: unknown[]) => {
      tail = next;
    },
  };
}

test("idle Claude quota reply becomes blocked without lastError; reads are cached", async () => {
  const f = noticeFixture([
    entry("quota"),
    entry("quota-finished", { attentionReason: "finished" }),
  ]);
  const options = { nowMs: NOW_MS, quotaNotice: f.quotaNotice };
  const result = await listPaseoRows(f.paseo, options);
  assert.deepEqual(
    result.rows.map((r) => r.state),
    ["blocked", "blocked"],
  );
  assert.equal(result.rows[0].detail, notice);
  await listPaseoRows(f.paseo, options);
  assert.equal(f.reads(), 2);
});

test("a later prompt, tool or normal reply clears older quota evidence", async () => {
  for (const type of [
    "user_message",
    "tool_call",
    "reasoning",
    "assistant_message",
  ]) {
    const f = noticeFixture();
    f.setTail([
      timelineItem("assistant_message", notice),
      timelineItem(type, "Recovered"),
    ]);
    const result = await listPaseoRows(f.paseo, {
      nowMs: NOW_MS,
      quotaNotice: f.quotaNotice,
    });
    assert.equal(result.rows[0].state, "idle", type);
  }
  const f = noticeFixture();
  f.setTail([
    timelineItem("assistant_message", `Documentation says: ${notice}`),
  ]);
  assert.equal(
    (
      await listPaseoRows(f.paseo, {
        nowMs: NOW_MS,
        quotaNotice: f.quotaNotice,
      })
    ).rows[0].state,
    "idle",
  );
});

test("running, permission-waiting, closed and archived agents are never probed for quota replies", async () => {
  const f = noticeFixture([
    entry("working", { status: "running" }),
    entry("permission", { pendingPermissions: [{ id: "p" }] }),
    entry("closed", { status: "closed" }),
    entry("archived", {
      status: "closed",
      archivedAt: new Date(NOW_MS).toISOString(),
    }),
  ]);
  const result = await listPaseoRows(f.paseo, {
    nowMs: NOW_MS,
    quotaNotice: f.quotaNotice,
  });
  assert.deepEqual(
    result.rows.map((r) => r.state),
    ["working", "waiting", "idle"],
  );
  assert.equal(f.reads(), 0);
});

test("changed session revision invalidates quota evidence and failed reads do not infer blocks", async () => {
  const f = noticeFixture();
  const a = agent("quota");
  assert.equal(await f.quotaNotice(a), notice);
  f.setTail([timelineItem("assistant_message", "Work completed")]);
  assert.equal(
    await f.quotaNotice({ ...a, updatedAt: new Date(NOW_MS).toISOString() }),
    null,
  );
  f.paseo.agents.ref = () => ({
    timeline: {
      refetch: async () => {
        throw new Error("offline");
      },
    },
  });
  assert.equal(await f.quotaNotice({ ...a, updatedAt: "new revision" }), null);
  assert.equal(QUOTA_ERROR.test(notice), true);
});

test("session context uses provider window fields independently of accumulated tokens", async () => {
  const { rows } = await list([
    entry("cx", {
      provider: "codex",
      model: "custom-model",
      thinkingOptionId: "high",
      currentModeId: "auto",
      cwd: "/workspace/test",
      lastUsage: {
        contextWindowUsedTokens: 182990,
        contextWindowMaxTokens: 475000,
        inputTokens: 9000000,
        outputTokens: 9999,
        cachedInputTokens: 8000000,
      },
    }),
  ]);
  assert.deepEqual(rows[0].context, { usedTokens: 182990, maxTokens: 475000 });
  assert.equal(rows[0].thinking, "high");
  assert.equal(rows[0].mode, "auto");
  assert.equal(rows[0].cwd, "/workspace/test");
});

test("invalid or missing context does not discard sessions and valid zero is retained", async () => {
  const usages = [
    undefined,
    null,
    { contextWindowUsedTokens: 0, contextWindowMaxTokens: 1000000 },
    { contextWindowUsedTokens: -1, contextWindowMaxTokens: 0 },
    { contextWindowUsedTokens: NaN, contextWindowMaxTokens: Infinity },
    { contextWindowUsedTokens: 42 },
    { contextWindowMaxTokens: 200000 },
    { contextWindowUsedTokens: "12", contextWindowMaxTokens: -1 },
    "broken",
  ];
  const { rows, source } = await list(
    usages.map((lastUsage, i) => entry(String(i), { lastUsage })),
  );
  assert.equal(rows.length, usages.length);
  assert.equal(source.status, "ok");
  assert.deepEqual(
    rows.map((r) => r.context),
    [
      { usedTokens: null, maxTokens: null },
      { usedTokens: null, maxTokens: null },
      { usedTokens: 0, maxTokens: 1000000 },
      { usedTokens: null, maxTokens: null },
      { usedTokens: null, maxTokens: null },
      { usedTokens: 42, maxTokens: null },
      { usedTokens: null, maxTokens: 200000 },
      { usedTokens: null, maxTokens: null },
      { usedTokens: null, maxTokens: null },
    ],
  );
});

test("new snapshots replace context after compaction and model changes", async () => {
  const before = await list([
    entry("s", {
      model: "first",
      lastUsage: {
        contextWindowUsedTokens: 250000,
        contextWindowMaxTokens: 200000,
      },
    }),
  ]);
  const after = await list([
    entry("s", {
      model: "second",
      lastUsage: {
        contextWindowUsedTokens: 80000,
        contextWindowMaxTokens: 1000000,
      },
    }),
  ]);
  assert.equal(before.rows[0].context?.usedTokens, 250000);
  assert.equal(after.rows[0].model, "second");
  assert.deepEqual(after.rows[0].context, {
    usedTokens: 80000,
    maxTokens: 1000000,
  });
});

test("workspace rows expose projectKey for public ProjectIcon rendering", async () => {
  const placed = (id: string, projectKey: string) => ({
    ...entry(id),
    project: { projectKey, projectName: "proj", workspaceName: id },
  });
  const { rows, source } = await list([
    placed("icon", "prj_icon"),
    entry("legacy"),
  ]);
  assert.equal(rows.find((row) => row.ref === "icon")?.projectKey, "prj_icon");
  assert.equal(rows.find((row) => row.ref === "legacy")?.projectKey, null);
  assert.equal(rows.length, 2);
  assert.equal(source.status, "ok");
});

test("session cards project summary, GitHub and managed subagents while keeping internal identity", async () => {
  const placed = {
    ...entry("a"),
    project: {
      projectName: "repo",
      workspaceName: "work",
      checkout: { remoteUrl: "git@github.com:owner/repo.git" },
    },
  };
  const result = await listPaseoRows(
    paseoWith([
      placed,
      entry("child", { status: "running", labels: { [PARENT_LABEL]: "a" } }),
    ]),
    {
      nowMs: NOW_MS,
      summary: async () => "Recent progress",
    },
  );
  const row = result.rows.find((r) => r.ref === "a")!;
  assert.equal(row.name, "agent a");
  assert.equal(row.state, "working");
  assert.equal(row.summary, "Recent progress");
  assert.equal(row.githubRepo, "owner/repo");
  assert.equal(row.subagents, 1);
  assert.equal(row.activeSubagents, 1);
  assert.equal(row.subagentsPartial, false);
  assert.equal(
    result.rows.find((r) => r.ref === "child"),
    undefined,
  );
});

test("idle or review parent with active managed subagents is treated as working", async () => {
  const result = await listPaseoRows(
    paseoWith([
      entry("parent-review", { attentionReason: "finished" }),
      entry("child-running", {
        status: "running",
        activeTurn: { startedAt: new Date(NOW_MS - 60_000).toISOString() },
        labels: { [PARENT_LABEL]: "parent-review" },
      }),
    ]),
    { nowMs: NOW_MS },
  );
  const parent = result.rows.find((r) => r.ref === "parent-review")!;
  assert.equal(parent.state, "working");
  assert.equal(parent.detail, null);
  assert.equal(parent.activeSubagents, 1);
  assert.equal(parent.runningSince, (NOW_MS - 60_000) / 1000);
  assert.equal(
    result.rows.find((r) => r.ref === "child-running"),
    undefined,
  );
});

test("settled sessions expose replyHint while running sessions keep replyHint null", async () => {
  const result = await listPaseoRows(
    paseoWith([
      entry("ask", { status: "idle" }),
      entry("run", { status: "running" }),
    ]),
    {
      nowMs: NOW_MS,
      summary: async (a: { id: string }) =>
        a.id === "ask"
          ? "Cambios listos. ¿Lo despliego ahora?"
          : "¿Pregunta en mitad de turno?",
    },
  );
  const askRow = result.rows.find((r) => r.ref === "ask")!;
  const runRow = result.rows.find((r) => r.ref === "run")!;
  assert.deepEqual(askRow.replyHint, { kind: "ok", label: "Ready: OK" });
  assert.equal(runRow.replyHint, null);
});
