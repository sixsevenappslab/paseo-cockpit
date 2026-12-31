import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { Overview } from "../shared/cockpit";
import { createOverview } from "../server/overview";
import {
  entry,
  NOW_MS,
  NOW_S,
  paseoFailing,
  paseoHanging,
  paseoWith,
  tempDir,
} from "./helpers";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const noRefresh = {
  maybeStart: () => false,
  isRunning: () => false,
  lastFailure: () => null,
};

function env(dir: string) {
  return {
    XDG_STATE_HOME: join(dir, "state"),
    COCKPIT_HARNESS_ROOT: join(dir, "harness"),
  } as NodeJS.ProcessEnv;
}

function writeUsage(dir: string, generatedAt = NOW_S - 60) {
  const state = join(dir, "state", "paseo-cockpit");
  mkdirSync(state, { recursive: true });
  const win = {
    input: 1,
    output: 1,
    cache_read: 1,
    cache_write: 1,
    messages: 1,
  };
  const e = {
    status: "ok",
    detail: "",
    data_until: generatedAt,
    windows: { "1d": win, "7d": win, "30d": win },
  };
  writeFileSync(
    join(state, "usage.json"),
    JSON.stringify({
      version: 1,
      generated_at: generatedAt,
      harnesses: {
        claude: e,
        codex: e,
        opencode: e,
        antigravity: {
          status: "unknown",
          detail: "sin contadores",
          windows: null,
        },
      },
    }),
  );
}

const make = (
  dir: string,
  deps: Partial<Parameters<typeof createOverview>[0]> = {},
) =>
  createOverview({
    paseo: paseoWith([]),
    env: env(dir),
    home: dir,
    nowMs: () => NOW_MS,
    refresher: noRefresh,
    accountQuotas: async () => ({ status: "ok", detail: null, reports: [] }),
    ...deps,
  });

test("unset COCKPIT_USAGE_SCRIPT disables snapshot reading, locks and refresh even with stale usage.json", async () => {
  const dir = tempDir(cleanups);
  writeUsage(dir, NOW_S - 86_400);
  let execCalls = 0;
  const o = await createOverview({
    paseo: paseoWith([entry("a")]),
    env: { XDG_STATE_HOME: join(dir, "state") },
    home: dir,
    nowMs: () => NOW_MS,
    accountQuotas: async () => ({ status: "ok", detail: null, reports: [] }),
    execFile: async () => {
      execCalls++;
      return { stdout: "" };
    },
  })();
  assert.deepEqual(o.sources.quota, { status: "disabled" });
  assert.equal(o.quota, null);
  assert.equal(o.refreshing, false);
  assert.equal(existsSync(join(dir, "state", "paseo-cockpit", "usage.lock")), false);
  assert.equal(execCalls, 0);
  assert.equal(o.sources.harness.status, "ok");
  assert.ok(o.harness?.every((h) => h.status === "absent"));
  assert.equal(Overview.safeParse(o).success, true);
});

test("Paseo sessions and four sources produce valid output without spawning the legacy collector", async () => {
  const dir = tempDir(cleanups);
  writeUsage(dir);
  const o = await make(dir, {
    paseo: paseoWith([entry("a"), entry("b", { status: "running" })]),
    execFile: async () => {
      throw new Error("The legacy collector must not run");
    },
  })();
  assert.deepEqual(
    o.rows.map((r) => r.source),
    ["paseo", "paseo"],
  );
  assert.equal(o.sources.paseo.status, "ok");
  assert.equal("tmux" in o.sources, false);
  assert.equal(o.sources.quota.status, "ok");
  assert.equal(Overview.safeParse(o).success, true);
});

test("each source failing alone leaves the others intact", async () => {
  const dir = tempDir(cleanups);
  writeUsage(dir);
  const base = { paseo: paseoWith([entry("a")]) };

  const noPaseo = await make(dir, {
    paseo: paseoFailing(new Error("ECONNREFUSED")),
  })();
  assert.equal(noPaseo.sources.paseo.status, "unknown");
  assert.equal(noPaseo.sources.quota.status, "ok");

  const noQuota = await make(dir, { ...base, env: env(tempDir(cleanups)) })();
  assert.equal(noQuota.sources.quota.status, "unknown");
  assert.equal(noQuota.rows.length, 1);
});

test("every source key is always present in the answer", async () => {
  const dir = tempDir(cleanups);
  const o = await make(dir)();
  assert.deepEqual(Object.keys(o.sources).sort(), [
    "harness",
    "logins",
    "paseo",
    "quota",
  ]);
});

test("all sources down: the answer is complete, marked unknown with reasons, and quick (< 8 s)", async () => {
  const empty = tempDir(cleanups);
  const started = Date.now();
  const o = await createOverview({
    paseo: paseoHanging,
    env: env(empty),
    home: empty,
    refresher: noRefresh,
    accountQuotas: async () => ({ status: "ok", detail: null, reports: [] }),
    paseoTimeoutMs: 6000,
  })();
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 8000, `took ${elapsed} ms`);
  assert.equal(o.sources.paseo.status, "unknown");
  assert.equal(o.sources.quota.status, "unknown");
  assert.equal(o.sources.harness.status, "unknown");
  // logins: nothing exists under the empty home, so every CLI is "ausente" (a real answer, not a failure)
  assert.ok(o.logins?.every((l) => l.status === "ausente"));
  for (const s of Object.values(o.sources))
    if (s.status === "unknown") assert.ok(s.detail, "a reason is always given");
  assert.equal(Overview.safeParse(o).success, true);
});

test("a refresh that is running is announced; the answer does not wait for it", async () => {
  const dir = tempDir(cleanups);
  let started = 0;
  const o = await make(dir, {
    refresher: {
      maybeStart: () => (started++, true),
      isRunning: () => true,
      lastFailure: () => null,
    },
  })();
  assert.equal(started, 1);
  assert.equal(o.refreshing, true);
  assert.equal(o.sources.quota.detail, "no snapshot");
});

test("a failed refresh explains itself in the quota source", async () => {
  const dir = tempDir(cleanups);
  const o = await make(dir, {
    refresher: { ...noRefresh, lastFailure: () => "refresh timed out" },
  })();
  assert.equal(o.sources.quota.detail, "no snapshot; refresh timed out");
});

test("a generic codex error stays error regardless of legacy snapshot limit data", async () => {
  const dir = tempDir(cleanups);
  const state = join(dir, "state", "paseo-cockpit");
  mkdirSync(state, { recursive: true });
  const win = {
    input: 1,
    output: 1,
    cache_read: 1,
    cache_write: 1,
    messages: 1,
  };
  const codex = {
    status: "ok",
    windows: { "1d": win, "7d": win, "30d": win },
    limit: {
      primary: {
        used_percent: 100,
        window_minutes: 300,
        resets_at: NOW_S + 3600,
      },
      secondary: null,
      plan_type: "plus",
      reached: null,
      observed_at: NOW_S,
    },
  };
  writeFileSync(
    join(state, "usage.json"),
    JSON.stringify({
      version: 1,
      generated_at: NOW_S - 30,
      harnesses: { codex },
    }),
  );
  const o = await make(dir, {
    paseo: paseoWith([
      entry("cx", {
        provider: "codex/gpt-5.5",
        status: "error",
        lastError: "stream closed",
      }),
    ]),
  })();
  assert.equal(o.rows[0].state, "error");
});

test("a failing refresh is shown even while the old snapshot still looks fresh", async () => {
  const dir = tempDir(cleanups);
  writeUsage(dir);
  const o = await make(dir, {
    refresher: { ...noRefresh, lastFailure: () => "refresh failed" },
  })();
  assert.deepEqual(o.sources.quota, {
    status: "ok",
    ageSeconds: 60,
    detail: "refresh failed",
  });
});

test("a failing account quota source preserves sessions and the local usage snapshot", async () => {
  const dir = tempDir(cleanups);
  writeUsage(dir);
  const result = await make(dir, {
    paseo: paseoWith([entry("still-visible")]),
    accountQuotas: async () => {
      throw new Error("source unavailable");
    },
  })();
  assert.equal(result.sources.paseo.status, "ok");
  assert.equal(result.rows[0].ref, "still-visible");
  assert.equal(result.sources.quota.status, "ok");
  assert.equal(result.quota?.length, 4);
  assert.equal(result.accountQuotas?.status, "unknown");
  assert.deepEqual(result.accountQuotas?.reports, []);
  Overview.parse(result);
});

test("default overview spawns no AI brief commands and forwards projectKey on rows", async () => {
  const dir = tempDir(cleanups);
  const calls: string[] = [];
  const o = await createOverview({
    paseo: {
      agents: {
        list: async () => ({
          entries: [
            {
              ...entry("s1"),
              project: {
                projectKey: "prj_alpha",
                projectName: "alpha",
                workspaceName: "main",
              },
            },
          ],
          pageInfo: { hasMore: false },
        }),
        ref: () => ({
          timeline: {
            refetch: async () => ({
              entries: [
                { item: { type: "assistant_message", text: "Task completed." } },
              ],
            }),
          },
        }),
      },
    },
    env: { XDG_STATE_HOME: join(dir, "state") },
    home: dir,
    nowMs: () => NOW_MS,
    accountQuotas: async () => ({ status: "ok", detail: null, reports: [] }),
    execFile: async (file) => {
      calls.push(file);
      return { stdout: "" };
    },
  })();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(o.rows[0].projectKey, "prj_alpha");
  assert.ok(!calls.includes("opencode") && !calls.includes("claude"));
});

test("overview uses per-call scoped Paseo clients after earlier ones are disposed (Paseo 0.23+)", async () => {
  const dir = tempDir(cleanups);
  let serverTimelineCalls = 0;
  const serverPaseo = {
    agents: {
      list: async () => {
        throw new Error("overview must list sessions through the caller-scoped client");
      },
      ref: () => ({
        timeline: {
          refetch: async () => {
            serverTimelineCalls++;
            return {
              entries: [
                { item: { type: "assistant_message", text: "Digest from server.paseo" } },
              ],
            };
          },
        },
      }),
    },
  };
  const scopedClient = (id: string) => {
    let disposed = false;
    const guard = () => {
      if (disposed) {
        throw new Error(
          "Caller-scoped context.paseo cannot be used after its handler returned; use the current handler's context.paseo or server.paseo.",
        );
      }
    };
    return {
      dispose() {
        disposed = true;
      },
      api: {
        agents: {
          list: async () => {
            guard();
            return {
              entries: [entry(id)],
              pageInfo: { hasMore: false },
            };
          },
          ref: () => ({
            timeline: {
              refetch: async () => {
                guard();
                return { entries: [] };
              },
            },
          }),
        },
      },
    };
  };

  const build = createOverview({
    paseo: serverPaseo,
    env: env(dir),
    home: dir,
    nowMs: () => NOW_MS,
    refresher: noRefresh,
    accountQuotas: async () => ({ status: "ok", detail: null, reports: [] }),
  });

  const first = scopedClient("s1");
  const r1 = await build({ paseo: first.api });
  first.dispose();
  assert.equal(r1.sources.paseo.status, "ok");
  assert.deepEqual(
    r1.rows.map((r) => r.ref),
    ["s1"],
  );
  assert.equal(r1.rows[0].summary, "Digest from server.paseo");
  assert.equal(serverTimelineCalls, 1);

  const second = scopedClient("s2");
  const r2 = await build({ paseo: second.api });
  second.dispose();
  assert.equal(r2.sources.paseo.status, "ok");
  assert.deepEqual(
    r2.rows.map((r) => r.ref),
    ["s2"],
  );
  assert.equal(r2.rows[0].summary, "Digest from server.paseo");
});
