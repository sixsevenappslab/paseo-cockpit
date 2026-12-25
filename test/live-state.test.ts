import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearOptimisticWorking,
  decodeLiveAgentGroups,
  encodeLiveAgentGroup,
  getOptimisticWorkingSnapshot,
  liveAgentSignature,
  markOptimisticWorking,
  overlayLiveAgents,
  pruneConfirmedOptimistic,
  readLiveRunningSince,
  subscribeOptimisticWorking,
  syncLiveRunningSince,
  type LiveAgentState,
} from "../client/live-state";
import type { OverviewT, RowT } from "../shared/cockpit";

const row = (overrides: Partial<RowT> = {}): RowT => ({
  source: "paseo",
  ref: "agent-1",
  name: "Sesión 1",
  harness: "codex",
  model: "gpt-5.4",
  project: "proj",
  workspace: "main",
  state: "idle",
  detail: null,
  runningSince: null,
  lastActivity: 1000,
  subagents: 0,
  parentRef: null,
  idleDays: null,
  ...overrides,
});

const overview = (rows: RowT[], generatedAt = 1000): OverviewT => ({
  generatedAt,
  rows,
  sources: {
    paseo: { status: "ok" },
    quota: { status: "ok" },
    logins: { status: "ok" },
    harness: { status: "ok" },
  },
  quota: null,
  logins: null,
  harness: null,
  refreshing: false,
});

const live = (overrides: Partial<LiveAgentState> = {}): LiveAgentState => ({
  id: "agent-1",
  status: "idle",
  backgroundWorkCount: 0,
  requiresAttention: false,
  attentionReason: null,
  parentId: null,
  ...overrides,
});

const toMap = (entries: LiveAgentState[]) =>
  new Map(entries.map((entry) => [entry.id, entry]));

test("encodeLiveAgentGroup and decodeLiveAgentGroups round-trip across statuses, optional backgroundWork, and malformed groups", () => {
  const baseSnapshot = {
    id: "a1",
    hostId: "srv-1",
    status: "running" as const,
    backgroundWork: { count: 2 },
    requiresAttention: true,
    attentionReason: "permission" as const,
    parentAgent: {
      kind: "agent" as const,
      key: '["srv-1","p1"]',
      hostId: "srv-1",
      id: "p1",
    },
    parentAgentId: null,
  };
  const encoded = encodeLiveAgentGroup(baseSnapshot) as {
    key: string;
    title: string;
  };
  assert.equal(encoded.key, "srv-1:a1");
  assert.equal(
    encoded.title,
    (
      encodeLiveAgentGroup({
        ...baseSnapshot,
        backgroundWork: { count: 5 },
      }) as { title: string }
    ).title,
  );

  // Older Paseo 0.16.x snapshots may omit backgroundWork completely.
  const encodedLegacy = encodeLiveAgentGroup({
    id: "a2",
    hostId: "srv-1",
    status: "initializing",
    requiresAttention: false,
    attentionReason: null,
    parentAgent: null,
    parentAgentId: null,
  }) as { key: string; title: string };
  assert.equal(encodedLegacy.key, "srv-1:a2");

  const encodedPipeParent = encodeLiveAgentGroup({
    id: "a3",
    hostId: "srv-1",
    status: "closed",
    backgroundWork: { count: 0 },
    requiresAttention: false,
    attentionReason: null,
    parentAgent: null,
    parentAgentId: "parent|seg",
  }) as { key: string; title: string };

  assert.equal(decodeLiveAgentGroups([]).size, 0);

  const decoded = decodeLiveAgentGroups([
    { key: encoded.key, title: encoded.title, items: [{ id: "a1" }] },
    {
      key: encodedLegacy.key,
      title: encodedLegacy.title,
      items: [{ id: "a2" }],
    },
    {
      key: encodedPipeParent.key,
      title: encodedPipeParent.title,
      items: [{ id: "a3" }],
    },
    {
      key: "srv-1:a4",
      title: "error|0|1|unknown_reason|",
      items: [{ id: "a4" }],
    },
    { key: "bad-no-items", title: "idle|0|0||", items: [] },
    { key: "bad-status", title: "bogus|0|0||", items: [{ id: "a5" }] },
    { key: "bad-null-title", title: null, items: [{ id: "a6" }] },
    { key: "bad-short", title: "idle|0", items: [{ id: "a7" }] },
  ]);

  assert.equal(decoded.size, 4);
  assert.deepEqual(decoded.get("a1"), {
    id: "a1",
    status: "running",
    backgroundWorkCount: 1,
    requiresAttention: true,
    attentionReason: "permission",
    parentId: "p1",
  });
  assert.deepEqual(decoded.get("a2"), {
    id: "a2",
    status: "initializing",
    backgroundWorkCount: 0,
    requiresAttention: false,
    attentionReason: null,
    parentId: null,
  });
  assert.deepEqual(decoded.get("a3"), {
    id: "a3",
    status: "closed",
    backgroundWorkCount: 0,
    requiresAttention: false,
    attentionReason: null,
    parentId: "parent|seg",
  });
  assert.deepEqual(decoded.get("a4"), {
    id: "a4",
    status: "error",
    backgroundWorkCount: 0,
    requiresAttention: true,
    attentionReason: null,
    parentId: null,
  });
});

test("liveAgentSignature handles empty maps, ordering, and every field transition", () => {
  assert.equal(liveAgentSignature(new Map()), "");

  const base = live({ id: "a", status: "idle" });
  const other = live({ id: "b", status: "running" });
  const sig1 = liveAgentSignature(toMap([other, base]));
  const sig2 = liveAgentSignature(toMap([base, other]));
  assert.equal(sig1, sig2);

  for (const variant of [
    live({ id: "a", status: "running" }),
    live({ id: "a", backgroundWorkCount: 1 }),
    live({ id: "a", requiresAttention: true }),
    live({ id: "a", attentionReason: "finished" }),
    live({ id: "a", parentId: "p1" }),
  ]) {
    assert.notEqual(sig1, liveAgentSignature(toMap([variant, other])));
  }
});

test("overlayLiveAgents promotes idle, review, blocked, error, and missing-lastActivity rows cleanly", () => {
  const initial = overview([
    row({
      ref: "r-review",
      state: "review",
      detail: "turno terminado",
      replyHint: { kind: "ok", label: "OK" },
      lastActivity: 900,
    }),
    row({
      ref: "r-blocked",
      state: "blocked",
      detail: "usage limit reached",
      lastActivity: 800,
    }),
    row({
      ref: "r-error",
      state: "error",
      detail: "boom",
      lastActivity: null,
    }),
    row({
      ref: "r-already-working",
      state: "working",
      detail: null,
      replyHint: null,
      runningSince: 950,
      lastActivity: 1200,
    }),
  ]);

  const liveById = toMap([
    live({ id: "r-review", status: "running" }),
    live({ id: "r-blocked", status: "initializing" }),
    live({ id: "r-error", status: "running", attentionReason: "error" }),
    live({ id: "r-already-working", status: "running" }),
  ]);

  const runningSinceById = new Map([
    ["r-review", 1040],
    ["r-error", 1050],
  ]);

  const next = overlayLiveAgents(initial, liveById, {
    nowMs: 1_055_000,
    runningSinceById,
  });
  assert.notEqual(next, initial);
  assert.equal(next.rows[0].state, "working");
  assert.equal(next.rows[0].detail, null);
  assert.equal(next.rows[0].replyHint, null);
  assert.equal(next.rows[0].runningSince, 1040);
  assert.equal(next.rows[0].lastActivity, 1040);

  assert.equal(next.rows[1].state, "working");
  assert.equal(next.rows[1].runningSince, 1055);

  assert.equal(next.rows[2].state, "working");
  assert.equal(next.rows[2].runningSince, 1050);
  assert.equal(next.rows[2].lastActivity, 1050);

  // Already clean working row keeps its own reference and higher lastActivity.
  assert.equal(next.rows[3], initial.rows[3]);
});

test("overlayLiveAgents handles managed children, cycles, self-parenting, and missing parents", () => {
  const initial = overview([
    row({ ref: "root", state: "idle" }),
    row({ ref: "orphan", state: "idle" }),
    row({ ref: "self", state: "idle" }),
    row({ ref: "cyc-a", state: "idle" }),
  ]);
  const liveById = toMap([
    live({ id: "root", status: "idle" }),
    live({ id: "child", status: "idle", parentId: "root" }),
    live({ id: "grandchild", status: "running", parentId: "child" }),
    live({ id: "orphan", status: "idle", parentId: "missing-parent" }),
    live({ id: "orphan-child", status: "running", parentId: "orphan" }),
    live({ id: "self", status: "idle", parentId: "self" }),
    live({ id: "cyc-a", status: "idle", parentId: "cyc-b" }),
    live({ id: "cyc-b", status: "running", parentId: "cyc-a" }),
  ]);

  const next = overlayLiveAgents(initial, liveById, { nowMs: 1_100_000 });
  assert.equal(next.rows[0].state, "working");
  assert.equal(next.rows[1].state, "working");
  assert.equal(next.rows[2].state, "idle");
  assert.equal(next.rows[3].state, "idle");
});

test("overlayLiveAgents prioritizes error over stale permission (server parity) and clears stale detail", () => {
  const initial = overview([
    row({ ref: "a-waiting", state: "waiting", detail: "pide permiso" }),
    row({
      ref: "a-perm-err",
      state: "working",
      runningSince: 900,
    }),
    row({ ref: "a-blocked", state: "blocked", detail: "Quota reached" }),
    row({ ref: "a-err", state: "error", detail: "Old error" }),
  ]);

  const next = overlayLiveAgents(
    initial,
    toMap([
      live({
        id: "a-waiting",
        status: "running",
        requiresAttention: true,
        attentionReason: "permission",
      }),
      live({
        id: "a-perm-err",
        status: "error",
        requiresAttention: true,
        attentionReason: "permission",
      }),
      live({ id: "a-blocked", status: "error" }),
      live({ id: "a-err", status: "idle", attentionReason: "error" }),
    ]),
    { nowMs: 1_050_000 },
  );

  // Unchanged blocked/error/waiting rows preserve object identity, while working->error clears detail.
  assert.equal(next.rows[0].state, "waiting");
  assert.equal(next.rows[0].detail, "waiting for permission");
  assert.equal(next.rows[0].runningSince, null);

  assert.equal(next.rows[1].state, "error");
  assert.equal(next.rows[1].detail, null);
  assert.equal(next.rows[1].runningSince, null);

  assert.equal(next.rows[2], initial.rows[2]);
  assert.equal(next.rows[3], initial.rows[3]);

  // Transitioning from permission waiting to error clears stale "pide permiso" detail.
  const waitingToError = overlayLiveAgents(
    overview([row({ ref: "a1", state: "waiting", detail: "pide permiso" })]),
    toMap([live({ id: "a1", status: "error", attentionReason: "permission" })]),
    { nowMs: 1_060_000 },
  );
  assert.equal(waitingToError.rows[0].state, "error");
  assert.equal(waitingToError.rows[0].detail, null);
});

test("overlayLiveAgents handles backgroundWork, permission resolve, review without leaking detail, and recovered error", () => {
  const bgRow = overlayLiveAgents(
    overview([row({ ref: "bg", state: "review", detail: "turno terminado" })]),
    toMap([live({ id: "bg", status: "idle", backgroundWorkCount: 1 })]),
    { nowMs: 1_200_000 },
  );
  assert.equal(bgRow.rows[0].state, "working");

  // Transitioning from permission waiting directly to review must replace "pide permiso" with "turno terminado".
  const waitingToReview = overlayLiveAgents(
    overview([row({ ref: "a1", state: "waiting", detail: "pide permiso" })]),
    toMap([
      live({
        id: "a1",
        status: "idle",
        requiresAttention: true,
        attentionReason: null,
      }),
    ]),
    { nowMs: 1_200_000 },
  );
  assert.equal(waitingToReview.rows[0].state, "review");
  assert.equal(waitingToReview.rows[0].detail, "turn finished");
  assert.equal(waitingToReview.rows[0].runningSince, null);

  // Re-evaluating an already clean review row preserves reference identity.
  assert.equal(
    overlayLiveAgents(
      waitingToReview,
      toMap([
        live({
          id: "a1",
          status: "idle",
          requiresAttention: true,
          attentionReason: "finished",
        }),
      ]),
      { nowMs: 1_205_000 },
    ),
    waitingToReview,
  );

  // Clearing permission / review / recovered error all transition cleanly to idle.
  const cleared = overlayLiveAgents(
    overview([
      row({ ref: "a-perm", state: "waiting", detail: "pide permiso" }),
      row({ ref: "a-rev", state: "review", detail: "turno terminado" }),
      row({ ref: "a-work", state: "working", runningSince: 1000 }),
      row({ ref: "a-err", state: "error", detail: "old error" }),
    ]),
    toMap([
      live({ id: "a-perm", status: "idle" }),
      live({ id: "a-rev", status: "idle" }),
      live({ id: "a-work", status: "idle" }),
      live({ id: "a-err", status: "idle" }),
    ]),
    { nowMs: 1_210_000 },
  );
  for (const r of cleared.rows) {
    assert.equal(r.state, "idle");
    assert.equal(r.detail, null);
    assert.equal(r.runningSince, null);
  }
});

test("overlayLiveAgents preserves quota-blocked, native provider subagents, tmux, and empty inputs", () => {
  const initial = overview([
    row({ ref: "a-quota", state: "blocked", detail: "Hit your limit" }),
    row({
      ref: "a-native",
      state: "working",
      runningSince: 950,
      activeSubagents: 1,
    }),
    row({ source: "tmux", ref: "%12", state: "idle" }),
    row({ ref: "a-unknown", state: "idle" }),
  ]);

  assert.equal(
    overlayLiveAgents(initial, new Map(), { nowMs: 1_100_000 }),
    initial,
  );

  const liveById = toMap([
    live({ id: "a-quota", status: "idle" }),
    live({ id: "a-native", status: "idle" }),
  ]);
  assert.equal(
    overlayLiveAgents(initial, liveById, { nowMs: 1_100_000 }),
    initial,
  );
});

test("syncLiveRunningSince isolates hosts, tracks children/bg work without promoting children, and clears on stop", () => {
  const store = new Map<string, Map<string, number>>();
  assert.equal(syncLiveRunningSince(store, "srv-1", new Map(), 1000).size, 0);
  assert.equal(readLiveRunningSince(store, "srv-1"), undefined);

  const first = syncLiveRunningSince(
    store,
    "srv-1",
    toMap([
      live({ id: "root", status: "idle" }),
      live({ id: "child", status: "initializing", parentId: "root" }),
      live({ id: "bg", status: "idle", backgroundWorkCount: 1 }),
    ]),
    1000,
  );
  assert.equal(first.get("root"), 1000);
  assert.equal(first.get("bg"), 1000);
  assert.equal(first.has("child"), false);

  syncLiveRunningSince(
    store,
    "srv-2",
    toMap([live({ id: "other", status: "running" })]),
    1005,
  );

  const second = syncLiveRunningSince(
    store,
    "srv-1",
    toMap([live({ id: "root", status: "running" })]),
    1010,
  );
  assert.equal(second.get("root"), 1000);
  assert.equal(second.has("bg"), false);
  assert.equal(readLiveRunningSince(store, "srv-2")?.get("other"), 1005);

  syncLiveRunningSince(
    store,
    "srv-1",
    toMap([live({ id: "root", status: "idle" })]),
    1020,
  );
  assert.equal(readLiveRunningSince(store, "srv-1"), undefined);
  assert.equal(readLiveRunningSince(store, "srv-2")?.get("other"), 1005);
});

test("optimistic working store survives server clock skew, overrides blocked/error until agent_update, and notifies cleanly", () => {
  const host = "srv-opt-test";
  clearOptimisticWorking(host);
  try {
    // Empty/unseen inputs are no-ops.
    markOptimisticWorking(host, [], 1_000_000);
    assert.equal(getOptimisticWorkingSnapshot(host).size, 0);

    let notifications = 0;
    const unsubscribe = subscribeOptimisticWorking(host, () => {
      notifications++;
    });

    // Simulate server clock 120 seconds ahead of client clock: server overview.generatedAt
    // is newer than client nowMs/1000, yet optimistic working MUST still activate!
    const preSendServerOverview = overview(
      [
        row({
          ref: "a-blocked",
          state: "blocked",
          detail: "Usage limit reached",
          lastActivity: 900,
        }),
        row({
          ref: "a-review",
          state: "review",
          detail: "turno terminado",
          replyHint: { kind: "ok", label: "OK" },
          lastActivity: 900,
        }),
        row({ source: "tmux", ref: "%9", state: "idle" }),
        row({ ref: "a-missing-live", state: "idle" }),
      ],
      2_000,
    );

    markOptimisticWorking(
      host,
      ["a-blocked", "a-review", "a-missing-live"],
      1_000_000,
      6_000,
    );
    assert.equal(notifications, 1);

    // At nowMs = 1_005_999 (1 ms before expiry), live snapshot still reports stale error/finished:
    // both the blocked-with-error row and the review row MUST stay working, plus missing-live row!
    const staleLive = toMap([
      live({ id: "a-blocked", status: "error" }),
      live({
        id: "a-review",
        status: "idle",
        requiresAttention: true,
        attentionReason: "finished",
      }),
    ]);
    const duringGrace = overlayLiveAgents(preSendServerOverview, staleLive, {
      nowMs: 1_005_999,
      optimisticWorkingById: getOptimisticWorkingSnapshot(host),
    });
    assert.equal(duringGrace.rows[0].state, "working");
    assert.equal(duringGrace.rows[0].detail, null);
    assert.equal(duringGrace.rows[1].state, "working");
    assert.equal(duringGrace.rows[1].replyHint, null);
    assert.equal(duringGrace.rows[2].state, "idle");
    assert.equal(duringGrace.rows[3].state, "working");

    // Confirming one entry prunes only that entry while others remain.
    pruneConfirmedOptimistic(
      host,
      toMap([live({ id: "a-blocked", status: "initializing" })]),
      1_002_000,
    );
    assert.equal(notifications, 2);
    assert.equal(getOptimisticWorkingSnapshot(host).has("a-blocked"), false);
    assert.equal(getOptimisticWorkingSnapshot(host).has("a-review"), true);

    // At exact expiry boundary (nowMs === expiresAtMs), remaining entries prune and overlay falls back
    // to untouched server snapshot (preserving blocked/error detail cleanly!).
    pruneConfirmedOptimistic(host, staleLive, 1_006_000);
    assert.equal(getOptimisticWorkingSnapshot(host).size, 0);
    const afterExpiry = overlayLiveAgents(preSendServerOverview, staleLive, {
      nowMs: 1_006_000,
      optimisticWorkingById: getOptimisticWorkingSnapshot(host),
    });
    assert.equal(afterExpiry.rows[0].state, "blocked");
    assert.equal(afterExpiry.rows[0].detail, "Usage limit reached");

    // Re-adding optimistic entries prunes stale ones if present and respects clearOptimisticWorking.
    markOptimisticWorking(host, ["stale"], 1_000_000, 1_000);
    markOptimisticWorking(host, ["fresh"], 1_002_000, 6_000);
    assert.equal(getOptimisticWorkingSnapshot(host).has("stale"), false);
    assert.equal(getOptimisticWorkingSnapshot(host).has("fresh"), true);

    unsubscribe();
  } finally {
    clearOptimisticWorking(host);
  }
});

test("optimistic working timer expiry sweeps expired entries and notifies subscribers automatically", async () => {
  const host = "srv-opt-timer";
  clearOptimisticWorking(host);
  let notifications = 0;
  const unsubscribe = subscribeOptimisticWorking(host, () => {
    notifications++;
  });
  try {
    markOptimisticWorking(host, ["timed"], Date.now(), 15);
    assert.equal(getOptimisticWorkingSnapshot(host).has("timed"), true);
    const deadline = Date.now() + 1_000;
    while (
      getOptimisticWorkingSnapshot(host).size > 0 &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(getOptimisticWorkingSnapshot(host).size, 0);
    assert.equal(notifications >= 2, true);
  } finally {
    unsubscribe();
    clearOptimisticWorking(host);
  }
});
