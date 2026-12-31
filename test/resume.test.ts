import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { PaseoApi } from "@getpaseo/client";
import { ActionFailure, createActions } from "../server/act";
import type { ExecFileFn } from "../server/exec";
import {
  applicableWindows,
  backoff,
  createResumeScheduler,
  MAX_BACKOFF_MS,
  MAX_CHECKS,
  STALE_DISPATCH_MS,
  MIN_BACKOFF_MS,
  readAgentQuota,
  RESET_GRACE_MS,
} from "../server/resume";
import {
  recentResumeHistory,
  resumeLine,
  visibleResumeJobs,
} from "../client/model";
import { NOW_MS, tempDir } from "./helpers";

const H = 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const win = (id: string, usedPct: number, resetsAt: number | null) => ({
  id,
  label: id,
  usedPct,
  remainingPct: Math.max(0, 100 - usedPct),
  resetsAt: resetsAt === null ? null : iso(resetsAt),
  tone: "ok",
});

function fixture(cleanups: (() => void)[]) {
  const dir = tempDir(cleanups);
  let clock = NOW_MS;
  const now = () => clock;
  const agentState: Record<string, unknown> = {
    id: "a1",
    title: "Sesión uno",
    provider: "claude",
    model: "claude-opus-5-5",
    cwd: "/tmp/x",
    status: "error",
    archivedAt: null,
    lastUserMessageAt: iso(NOW_MS - H),
    lastError: "You've hit your limit",
    activeTurn: null,
    pendingPermissions: [],
    labels: {},
  };
  const sends: { ref: string; text: string }[] = [];
  const hooks: { send?: () => Promise<void>; refresh?: () => void } = {};
  const api = {
    agents: {
      ref: (ref: string) => ({
        refresh: async () => {
          hooks.refresh?.();
          return {
            agent: ref === agentState.id ? { ...agentState } : null,
          };
        },
        send: async (text: string) => {
          sends.push({ ref, text });
          await hooks.send?.();
        },
      }),
    },
  } as unknown as Pick<PaseoApi, "agents" | "workspaces">;
  let windows = [
    win("five_hour", 100, NOW_MS + H),
    win("weekly", 60, NOW_MS + 72 * H),
  ];
  let report: Record<string, unknown> | null = null;
  let reportId = "claude:acct.1";
  const quotaCalls: string[][] = [];
  const execFile: ExecFileFn = async (file, args) => {
    quotaCalls.push([file, ...args]);
    return {
      stdout: JSON.stringify([
        {
          id: reportId,
          sourceId: "claude",
          sourceLabel: "Claude",
          account: { label: "someone@example.com" },
          icon: "data:image/png;base64,AAAA",
          fetchedAt: iso(clock),
          successfulAt: iso(clock + 200),
          report: report ?? { status: "available", planLabel: "Max", windows },
        },
      ]),
    };
  };
  const actions = createActions(api, { now });
  const logs: string[] = [];
  const make = (
    wrap: (base: typeof actions) => Partial<typeof actions> = () => ({}),
  ) =>
    createResumeScheduler({
      dir,
      actionsFor: () => ({ ...actions, ...wrap(actions) }),
      execFile,
      now,
      log: (line) => logs.push(line),
      cli: { file: "/usr/bin/node", prefixArgs: ["/opt/paseo"] },
    paseoHome: "/tmp/paseo-home",
    });
  return {
    dir,
    api,
    agentState,
    sends,
    hooks,
    quotaCalls,
    logs,
    make,
    setWindows: (w: typeof windows) => (windows = w),
    setReport: (r: Record<string, unknown> | null) => (report = r),
    setReportId: (id: string) => (reportId = id),
    advance: (ms: number) => (clock += ms),
    now,
  };
}

test("readAgentQuota uses a fixed argv and keeps only the needed fields", async () => {
  const quota = await readAgentQuota("a1", {
    execFile: async (file, args, options) => {
      assert.equal(file, "/usr/bin/node");
      assert.deepEqual(args, [
        "/opt/paseo",
        "usage",
        "--agent",
        "a1",
        "--refresh",
        "--json",
        "--home",
        "/tmp/paseo-home",
      ]);
      assert.ok(options.timeout >= 15_000);
      assert.ok(options.maxBuffer > 0);
      return {
        stdout: JSON.stringify([
          {
            id: "claude:x",
            sourceId: "claude",
            account: { label: "someone@example.com" },
            icon: "data:...",
            fetchedAt: iso(NOW_MS),
            successfulAt: iso(NOW_MS + 100),
            report: {
              status: "available",
              windows: [win("five_hour", 10, NOW_MS + H)],
            },
          },
        ]),
      };
    },
    now: () => NOW_MS,
    cli: { file: "/usr/bin/node", prefixArgs: ["/opt/paseo"] },
    paseoHome: "/tmp/paseo-home",
  });
  assert.ok(quota.ok);
  assert.doesNotMatch(JSON.stringify(quota), /example\.com|data:/);
});

test("readAgentQuota rejects bad ids, errors, stale and ambiguous reports", async () => {
  let called = false;
  const never: ExecFileFn = async () => {
    called = true;
    return { stdout: "[]" };
  };
  const cli = { file: "n", prefixArgs: ["p"] };
  assert.equal(
    (await readAgentQuota("--host=evil", { execFile: never, cli })).ok,
    false,
  );
  assert.equal(called, false);
  const reply =
    (entries: unknown[]): ExecFileFn =>
    async () => ({ stdout: JSON.stringify(entries) });
  const base = {
    id: "r",
    sourceId: "claude",
    fetchedAt: iso(NOW_MS),
    successfulAt: iso(NOW_MS),
    report: { status: "available", windows: [] },
  };
  const now = () => NOW_MS;
  for (const entries of [
    [],
    [base, { ...base, id: "r2" }],
    [{ ...base, report: { status: "error", error: "boom" } }],
    [
      {
        ...base,
        report: {
          status: "unavailable",
          problem: { kind: "no_quota", detail: "x" },
        },
      },
    ],
    [
      {
        ...base,
        fetchedAt: iso(NOW_MS - 10 * 60_000),
        successfulAt: iso(NOW_MS - 10 * 60_000),
      },
    ],
    [{ ...base, successfulAt: undefined }],
  ])
    assert.equal(
      (await readAgentQuota("a1", { execFile: reply(entries), now, cli })).ok,
      false,
    );
  const failing: ExecFileFn = async () => {
    throw new Error("timeout");
  };
  assert.equal(
    (await readAgentQuota("a1", { execFile: failing, now, cli })).ok,
    false,
  );
  const garbage: ExecFileFn = async () => ({ stdout: "not json" });
  assert.equal(
    (await readAgentQuota("a1", { execFile: garbage, now, cli })).ok,
    false,
  );
  const notFetched = await readAgentQuota("a1", {
    execFile: reply([{ ...base, report: { status: "not_fetched" } }]),
    now,
    cli,
  });
  assert.deepEqual(notFetched, {
    ok: false,
    reason: "Official quota is not available right now.",
  });
});

test("applicableWindows keeps 5 h, weekly and the session model's own windows", () => {
  const w = (id: string) => ({
    id,
    usedPct: 0,
    remainingPct: 100,
    resetsAt: null,
  });
  const all = [
    w("five_hour"),
    w("weekly"),
    w("weekly_model_fable"),
    w("weekly_model_opus"),
    w("86400s"),
  ];
  assert.deepEqual(
    applicableWindows(all, "claude-opus-5-5").map((x) => x.id),
    ["five_hour", "weekly", "weekly_model_opus"],
  );
  assert.deepEqual(
    applicableWindows(all, null).map((x) => x.id),
    ["five_hour", "weekly"],
  );
});

test("schedule refuses when the quota has room, the session works or no reset is known", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const s = f.make();
  f.setWindows([
    win("five_hour", 40, NOW_MS + H),
    win("weekly", 60, NOW_MS + 72 * H),
  ]);
  assert.match((await s.schedule(f.api, "a1")).reason, /has room/);
  f.setWindows([
    win("five_hour", 100, null),
    win("weekly", 60, NOW_MS + 72 * H),
  ]);
  assert.match((await s.schedule(f.api, "a1")).reason, /reliable reset/);
  f.setWindows([win("five_hour", 100, NOW_MS + H)]);
  f.agentState.status = "running";
  assert.match((await s.schedule(f.api, "a1")).reason, /running/);
  f.agentState.status = "idle";
  f.agentState.pendingPermissions = [{ id: "p" }];
  assert.match((await s.schedule(f.api, "a1")).reason, /permission/);
  f.agentState.pendingPermissions = [];
  f.agentState.archivedAt = iso(NOW_MS);
  assert.match((await s.schedule(f.api, "a1")).reason, /archived/);
  f.agentState.archivedAt = null;
  f.setReport({ status: "error", error: "x" });
  assert.match((await s.schedule(f.api, "a1")).reason, /not available/);
  assert.equal(s.list().jobs.length, 0);
  assert.equal(f.sends.length, 0);
});

test("a blocked week outlasts the 5 h window and duplicates are refused", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const s = f.make();
  f.setWindows([
    win("five_hour", 100, NOW_MS + H),
    win("weekly", 100, NOW_MS + 50 * H),
  ]);
  const result = await s.schedule(f.api, "a1");
  assert.ok(result.job);
  assert.equal(result.job.nextCheck, NOW_MS + 50 * H + RESET_GRACE_MS);
  assert.deepEqual(
    result.job.blocking.map((b) => b.id),
    ["five_hour", "weekly"],
  );
  assert.match((await s.schedule(f.api, "a1")).reason, /already has/);
  assert.match(
    resumeLine(result.job, NOW_MS),
    /waiting for quota · 5 h, weekly · checks in 2 d/,
  );
  assert.match(
    resumeLine(result.job, NOW_MS, "es"),
    /esperando cuota · 5 h, semanal · comprueba en 2 d/,
  );
});

test("sends one fixed continue prompt after the reset, even though resetsAt moved forward", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const s = f.make();
  const { job } = await s.schedule(f.api, "a1");
  assert.ok(job);
  await s.run();
  assert.equal(f.sends.length, 0, "nothing is due yet");
  f.advance(H + RESET_GRACE_MS);
  f.setWindows([
    win("five_hour", 0, NOW_MS + 6 * H),
    win("weekly", 61, NOW_MS + 72 * H),
  ]);
  await s.run();
  assert.equal(f.sends.length, 1);
  assert.match(f.sends[0].text, /^continue\n\n\[Cockpit context/);
  assert.equal(s.list().jobs[0].status, "sent");
  f.advance(H);
  await s.run();
  await f.make().run();
  assert.equal(f.sends.length, 1, "never sent twice");
  assert.ok(f.logs.every((line) => !line.includes("continue")));
});

test("passive runtime unload/reload between idle and closed does not supersede a scheduled resume", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  f.agentState.status = "idle";
  const s = f.make();
  const { job } = await s.schedule(f.api, "a1");
  assert.ok(job);
  f.agentState.status = "closed";
  f.advance(H + RESET_GRACE_MS);
  f.setWindows([
    win("five_hour", 0, NOW_MS + 6 * H),
    win("weekly", 61, NOW_MS + 72 * H),
  ]);
  await s.run();
  assert.equal(f.sends.length, 1);
  assert.equal(s.list().jobs[0].status, "sent");
});

test("still exhausted or a stale report reschedules with bounded backoff and no send", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const s = f.make();
  await s.schedule(f.api, "a1");
  f.advance(H + RESET_GRACE_MS);
  // 5 h is back but the week ran out meanwhile: every applicable window must have room.
  f.setWindows([
    win("five_hour", 0, NOW_MS + 6 * H),
    win("weekly", 100, NOW_MS + 30 * H),
  ]);
  await s.run();
  let job = s.list().jobs[0];
  assert.equal(job.status, "waiting");
  assert.equal(job.nextCheck, NOW_MS + 30 * H + RESET_GRACE_MS);
  f.advance(30 * H);
  f.setReport({ status: "error", error: "x" });
  const before = f.now();
  await s.run();
  job = s.list().jobs[0];
  assert.equal(job.status, "waiting");
  assert.ok(job.nextCheck! >= before + MIN_BACKOFF_MS);
  assert.equal(f.sends.length, 0);
  assert.equal(backoff(50), MAX_BACKOFF_MS);
  const calls = f.quotaCalls.length;
  await s.run();
  assert.equal(f.quotaCalls.length, calls, "no quota storm before nextCheck");
});

test("a session someone resumed is never interrupted", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const s = f.make();
  await s.schedule(f.api, "a1");
  f.agentState.lastUserMessageAt = iso(NOW_MS + 10 * 60_000);
  f.agentState.status = "idle";
  f.advance(H + RESET_GRACE_MS);
  f.setWindows([
    win("five_hour", 0, NOW_MS + 6 * H),
    win("weekly", 61, NOW_MS + 72 * H),
  ]);
  await s.run();
  assert.equal(f.sends.length, 0);
  assert.equal(s.list().jobs[0].status, "superseded");
});

test("cancellation before the reset prevents the send", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const s = f.make();
  const { job } = await s.schedule(f.api, "a1");
  assert.equal(s.cancel(job!.jobId).job?.status, "cancelled");
  assert.match(s.cancel(job!.jobId).reason, /finished/);
  f.advance(H + RESET_GRACE_MS);
  f.setWindows([
    win("five_hour", 0, NOW_MS + 6 * H),
    win("weekly", 61, NOW_MS + 72 * H),
  ]);
  await s.run();
  assert.equal(f.sends.length, 0);
});

test("a crash after dispatching is recorded as unknown and never retried", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const first = f.make();
  await first.schedule(f.api, "a1");
  // Simulate the previous process dying between persisting "dispatching" and the receipt.
  first.store.update((jobs) => {
    Object.assign(jobs[0], { status: "dispatching", owner: "dead-process" });
  });
  f.advance(H + RESET_GRACE_MS);
  f.setWindows([
    win("five_hour", 0, NOW_MS + 6 * H),
    win("weekly", 61, NOW_MS + 72 * H),
  ]);
  const restarted = f.make();
  restarted.attach(f.api);
  await restarted.run();
  await restarted.run();
  assert.equal(f.sends.length, 0);
  assert.equal(restarted.list().jobs[0].status, "unknown_no_retry");
  assert.match(
    restarted.cancel(restarted.list().jobs[0].jobId).reason,
    /finished/,
  );
});

test("a send that fails after dispatch is unknown_no_retry, not resent", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const s = f.make();
  await s.schedule(f.api, "a1");
  f.advance(H + RESET_GRACE_MS);
  f.setWindows([
    win("five_hour", 0, NOW_MS + 6 * H),
    win("weekly", 61, NOW_MS + 72 * H),
  ]);
  f.hooks.send = async () => {
    throw new Error("socket closed");
  };
  await s.run();
  f.hooks.send = undefined;
  f.advance(H);
  await s.run();
  assert.equal(f.sends.length, 1);
  assert.equal(s.list().jobs[0].status, "unknown_no_retry");
});

test("a changed quota account or an unreadable state file sends nothing", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const s = f.make();
  await s.schedule(f.api, "a1");
  f.advance(H + RESET_GRACE_MS);
  f.setWindows([
    win("five_hour", 0, NOW_MS + 6 * H),
    win("weekly", 61, NOW_MS + 72 * H),
  ]);
  f.setReportId("claude:other");
  await s.run();
  assert.equal(s.list().jobs[0].status, "superseded");
  writeFileSync(join(f.dir, "resume-jobs.json"), "{broken");
  assert.equal(s.list().available, false);
  assert.match((await s.schedule(f.api, "a1")).reason, /unreadable/);
  await s.run();
  assert.equal(f.sends.length, 0);
});

test("active jobs stay visible while normal terminal results move into recent history", () => {
  const job = (
    status: "waiting" | "sent" | "unknown_no_retry",
    updatedAt: number,
  ) => ({
    jobId: `${status}-${updatedAt}`,
    ref: "a1",
    name: "s",
    status,
    reason: "",
    nextCheck: status === "waiting" ? NOW_MS + H : null,
    blocking: [],
    createdAt: updatedAt,
    updatedAt,
  });
  const shown = visibleResumeJobs([
    job("waiting", NOW_MS - 72 * H),
    job("unknown_no_retry", NOW_MS - H),
    job("sent", NOW_MS - 30 * H),
  ]);
  assert.deepEqual(
    shown.map((j) => j.jobId),
    [`waiting-${NOW_MS - 72 * H}`, `unknown_no_retry-${NOW_MS - H}`],
  );
  assert.deepEqual(
    recentResumeHistory(
      [job("sent", NOW_MS - H), job("sent", NOW_MS - 30 * H)],
      NOW_MS,
    ).map((j) => j.jobId),
    [`sent-${NOW_MS - H}`],
  );
});

const due = (f: ReturnType<typeof fixture>) => {
  f.advance(H + RESET_GRACE_MS);
  f.setWindows([
    win("five_hour", 0, NOW_MS + 6 * H),
    win("weekly", 61, NOW_MS + 72 * H),
  ]);
};

test("cancelling while the job is being checked prevents the claim", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  let jobId = "";
  const s = f.make((base) => ({
    prepare: async (input) => {
      s.cancel(jobId);
      return base.prepare(input);
    },
  }));
  jobId = (await s.schedule(f.api, "a1")).job!.jobId;
  due(f);
  await s.run();
  assert.equal(f.sends.length, 0);
  assert.equal(s.list().jobs[0].status, "cancelled");
});

test("a change between the claim and the send is caught by the last look", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const s = f.make((base) => ({
    prepare: async (input) => {
      const review = await base.prepare(input);
      f.agentState.lastUserMessageAt = iso(NOW_MS + 2 * H);
      return review;
    },
  }));
  await s.schedule(f.api, "a1");
  due(f);
  await s.run();
  assert.equal(f.sends.length, 0);
  assert.equal(s.list().jobs[0].status, "superseded");
});

test("a claim taken over by another process is not sent", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const s = f.make();
  await s.schedule(f.api, "a1");
  due(f);
  f.hooks.refresh = () => {
    const [job] = s.store.read();
    if (job.status === "dispatching")
      s.store.update((jobs) => Object.assign(jobs[0], { owner: "other" }));
  };
  await s.run();
  assert.equal(f.sends.length, 0);
});

test("two schedulers running the same due job send at most once", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const a = f.make();
  await a.schedule(f.api, "a1");
  const b = f.make();
  b.attach(f.api);
  due(f);
  await Promise.all([a.run(), b.run(), a.run(), b.run()]);
  assert.equal(f.sends.length, 1);
  assert.equal(a.list().jobs[0].status, "sent");
});

test("a pre-send rejection goes back to the queue with backoff", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const s = f.make(() => ({
    act: async () => {
      throw new ActionFailure("Ya hay una acción en curso sobre esta sesión.");
    },
  }));
  await s.schedule(f.api, "a1");
  due(f);
  await s.run();
  const job = s.list().jobs[0];
  assert.equal(job.status, "waiting");
  assert.ok(job.nextCheck! > f.now());
  assert.equal(f.sends.length, 0);
});

test("a dispatch is recovered as unknown only once it is old", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const s = f.make();
  await s.schedule(f.api, "a1");
  s.store.update((jobs) =>
    Object.assign(jobs[0], {
      status: "dispatching",
      owner: "other",
      updatedAt: NOW_MS,
    }),
  );
  f.advance(STALE_DISPATCH_MS - 1000);
  await s.run();
  assert.equal(s.list().jobs[0].status, "dispatching");
  f.advance(2000);
  await s.run();
  assert.equal(s.list().jobs[0].status, "unknown_no_retry");
  assert.equal(f.sends.length, 0);
});

test("a quota that never becomes readable expires the job", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const s = f.make();
  await s.schedule(f.api, "a1");
  f.setReport({ status: "error", error: "x" });
  f.advance(H + RESET_GRACE_MS);
  for (let i = 0; i < MAX_CHECKS + 2; i++) {
    await s.run();
    f.advance(MAX_BACKOFF_MS);
  }
  assert.equal(s.list().jobs[0].status, "expired");
  assert.ok(f.quotaCalls.length <= MAX_CHECKS + 1);
  assert.equal(f.sends.length, 0);
});

test("a job that Cockpit keeps rejecting before sending expires", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  const ops = new Set<string>();
  const s = f.make(() => ({
    act: async (input) => {
      ops.add((input as { operationId: string }).operationId);
      throw new ActionFailure("Confirma los riesgos de esta acción.");
    },
  }));
  await s.schedule(f.api, "a1");
  due(f);
  for (let i = 0; i < MAX_CHECKS + 2; i++) {
    await s.run();
    f.advance(MAX_BACKOFF_MS);
  }
  assert.equal(s.list().jobs[0].status, "expired");
  assert.equal(ops.size, MAX_CHECKS, "each attempt is its own operation");
  assert.equal(f.sends.length, 0);
});

test("schedule preserves an already-attached long-lived client for background ticks (Paseo 0.23+)", async (t) => {
  const cleanups: (() => void)[] = [];
  t.after(() => cleanups.forEach((c) => c()));
  const f = fixture(cleanups);
  let scopedDisposed = false;
  let scopedRefreshes = 0;
  const scopedApi = {
    agents: {
      ref: (ref: string) => ({
        refresh: async () => {
          if (scopedDisposed)
            throw new Error("Caller-scoped context.paseo disposed");
          scopedRefreshes++;
          return f.api.agents.ref(ref).refresh();
        },
        send: async () => {
          throw new Error("background tick must not use the disposed RPC client");
        },
      }),
    },
  } as unknown as Pick<PaseoApi, "agents" | "workspaces">;

  const s = createResumeScheduler({
    dir: f.dir,
    actionsFor: (api) => createActions(api, { now: f.now }),
    execFile: async () => ({
      stdout: JSON.stringify([
        {
          id: "claude:acct.1",
          sourceId: "claude",
          fetchedAt: iso(f.now()),
          successfulAt: iso(f.now() + 200),
          report: {
            status: "available",
            windows: [
              win("five_hour", f.now() === NOW_MS ? 100 : 0, f.now() + H),
              win("weekly", 40, f.now() + 72 * H),
            ],
          },
        },
      ]),
    }),
    now: f.now,
    cli: { file: "/usr/bin/node", prefixArgs: ["/opt/paseo"] },
    paseoHome: "/tmp/paseo-home",
  });

  // Attach long-lived server.paseo at startup, then schedule with a disposable per-RPC client.
  s.attach(f.api);
  const scheduled = await s.schedule(scopedApi, "a1");
  scopedDisposed = true;
  assert.ok(scheduled.job);
  assert.equal(scopedRefreshes, 1);

  f.advance(H + RESET_GRACE_MS);
  await s.run();
  assert.equal(s.list().jobs[0].status, "sent");
  assert.equal(f.sends.length, 1);
});
