import assert from "node:assert/strict";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import {
  createRefresher,
  disabledUsage,
  readUsage,
  REFRESH_RETRY_MS,
  STALE_AFTER_S,
  type UsageReading,
} from "../server/usage";
import { NOW_MS, NOW_S, tempDir } from "./helpers";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const win = (n: number) => ({
  input: n,
  output: n,
  cache_read: n,
  cache_write: n,
  messages: n,
});
const windows = { "1d": win(1), "7d": win(2), "30d": win(3) };
const okEntry = {
  status: "ok",
  detail: "",
  data_until: NOW_S - 30,
  windows,
};

function snapshot(
  overrides: Record<string, unknown> = {},
  harnesses: Record<string, unknown> = {},
) {
  return {
    version: 1,
    generated_at: NOW_S - 120,
    harnesses: {
      claude: okEntry,
      codex: okEntry,
      opencode: okEntry,
      antigravity: {
        status: "unknown",
        detail: "sin contadores",
        windows: null,
      },
      ...harnesses,
    },
    ...overrides,
  };
}

function write(dir: string, content: unknown) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "usage.json"),
    typeof content === "string" ? content : JSON.stringify(content),
  );
}

const read = (dir: string) => readUsage({ dir, nowMs: NOW_MS });

test("a fresh snapshot gives windows and an ok source with its age", () => {
  const dir = tempDir(cleanups);
  write(dir, snapshot());
  const r = read(dir);
  assert.deepEqual(r.source, { status: "ok", ageSeconds: 120 });
  assert.equal(
    r.quota?.find((q) => q.harness === "claude")?.windows?.["30d"].input,
    3,
  );
  assert.equal(
    r.quota?.find((q) => q.harness === "antigravity")?.status,
    "unknown",
  );
});

test("missing, corrupt, empty and foreign snapshots are unknown with a reason", () => {
  const dir = tempDir(cleanups);
  assert.deepEqual(read(dir).source, {
    status: "unknown",
    detail: "no snapshot",
  });
  for (const bad of ['{"version":1,"harn', "", "[]", "null"]) {
    write(dir, bad);
    assert.deepEqual(
      read(dir).source,
      { status: "unknown", detail: "unreadable snapshot" },
      JSON.stringify(bad),
    );
  }
  for (const version of [2, 0]) {
    write(dir, snapshot({ version }));
    assert.deepEqual(read(dir).source, {
      status: "unknown",
      detail: "unsupported version",
    });
  }
  const { version: _omitted, ...noVersion } = snapshot();
  write(dir, noVersion);
  assert.equal(read(dir).source.status, "unknown");
  assert.ok(
    read(dir).quota?.every((q) => q.status === "unknown"),
    "every harness is still listed",
  );
});

test("staleness is exactly 3 hours: 2h59 is fresh, 3h01 is unknown but keeps its numbers dimmed by age", () => {
  const dir = tempDir(cleanups);
  write(dir, snapshot({ generated_at: NOW_S - (STALE_AFTER_S - 60) }));
  assert.equal(read(dir).source.status, "ok");
  write(dir, snapshot({ generated_at: NOW_S - (STALE_AFTER_S + 60) }));
  const r = read(dir);
  assert.deepEqual(r.source, {
    status: "unknown",
    detail: "stale snapshot",
    ageSeconds: STALE_AFTER_S + 60,
  });
  assert.equal(r.quota?.[0].status, "unknown");
  assert.ok(
    r.quota?.[0].windows,
    "numbers stay so the screen can show them with their age",
  );
  write(dir, snapshot({ generated_at: NOW_S - STALE_AFTER_S }));
  assert.equal(
    read(dir).source.status,
    "unknown",
    "age >= 3 h is already stale",
  );
});

test("a clock ahead of ours never gives a negative age", () => {
  const dir = tempDir(cleanups);
  write(dir, snapshot({ generated_at: NOW_S + 600 }));
  assert.equal(read(dir).ageSeconds, 0);
});

test("one broken entry only breaks itself", () => {
  const dir = tempDir(cleanups);
  write(
    dir,
    snapshot({}, { codex: { status: "ok", detail: "" }, opencode: "garbage" }),
  );
  const q = Object.fromEntries((read(dir).quota ?? []).map((x) => [x.harness, x]));
  assert.equal(q.claude.status, "ok");
  assert.equal(q.codex.status, "ok");
  assert.equal(q.codex.windows, null);
  assert.equal(q.opencode.status, "unknown");
  assert.equal(q.opencode.detail, "unreadable entry");
});

test("disabledUsage marks the source disabled with null quota", () => {
  assert.deepEqual(disabledUsage(), {
    quota: null,
    source: { status: "disabled" },
    ageSeconds: null,
  });
});

test("readUsage strips legacy limit metadata written by external scripts", () => {
  const dir = tempDir(cleanups);
  write(
    dir,
    snapshot(
      {},
      {
        codex: {
          ...okEntry,
          limit: {
            primary: {
              used_percent: 100,
              window_minutes: 300,
              resets_at: NOW_S + 3600,
            },
            secondary: null,
            plan_type: "plus",
            reached: "primary",
            observed_at: NOW_S - 60,
          },
        },
      },
    ),
  );
  const codex = read(dir).quota?.find((q) => q.harness === "codex")!;
  assert.equal(codex.status, "ok");
  assert.equal("limit" in codex, false);
});

// --- refresher -------------------------------------------------------------

type Call = { file: string; args: string[]; timeout: number };

function fakeRun(behaviour: "ok" | "fail" | "timeout" = "ok") {
  const calls: Call[] = [];
  const pending: (() => void)[] = [];
  const run = (file: string, args: string[], options: { timeout: number }) => {
    calls.push({ file, args, timeout: options.timeout });
    return new Promise<{ stdout: string }>((resolve, reject) => {
      pending.push(() => {
        if (behaviour === "ok") resolve({ stdout: "" });
        else
          reject(
            Object.assign(new Error("x"), { killed: behaviour === "timeout" }),
          );
      });
    });
  };
  return { run, calls, finish: () => pending.splice(0).forEach((f) => f()) };
}

const reading = (ageSeconds: number | null): UsageReading => ({
  quota: [],
  source: { status: "ok" },
  ageSeconds,
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test("refresh: launches only when due, with a fixed command, and never waits", async () => {
  const dir = tempDir(cleanups);
  const fake = fakeRun();
  const r = createRefresher({
    dir,
    script: "/x/usage_snapshot.py",
    execFile: fake.run,
  });
  assert.equal(
    r.maybeStart(reading(60)),
    false,
    "a 1-minute-old snapshot is fresh",
  );
  assert.equal(r.maybeStart(reading(599)), false);
  assert.equal(r.maybeStart(reading(600)), true, "10 minutes is the threshold");
  assert.deepEqual(fake.calls, [
    {
      file: "python3",
      args: ["/x/usage_snapshot.py"],
      timeout: 120_000,
    },
  ]);
  assert.equal(r.isRunning(), true);
  fake.finish();
  await settle();
  assert.equal(r.isRunning(), false);
});

test("refresh: no snapshot at all also launches", () => {
  const dir = tempDir(cleanups);
  const fake = fakeRun();
  assert.equal(
    createRefresher({ dir, script: "/s", execFile: fake.run }).maybeStart(
      reading(null),
    ),
    true,
  );
});

test("refresh: five simultaneous overviews launch one process (single flight)", () => {
  const dir = tempDir(cleanups);
  const fake = fakeRun();
  const r = createRefresher({ dir, script: "/s", execFile: fake.run });
  const started = [1, 2, 3, 4, 5].map(() => r.maybeStart(reading(660)));
  assert.deepEqual(started, [true, false, false, false, false]);
  assert.equal(fake.calls.length, 1);
});

test("refresh: the lock file survives a plugin reload", () => {
  const dir = tempDir(cleanups);
  const fake = fakeRun();
  createRefresher({ dir, script: "/s", execFile: fake.run }).maybeStart(
    reading(660),
  );
  assert.ok(existsSync(join(dir, "usage.lock")));
  const reloaded = createRefresher({ dir, script: "/s", execFile: fake.run });
  assert.equal(
    reloaded.maybeStart(reading(660)),
    false,
    "a second plugin instance must not start another run",
  );
  assert.equal(fake.calls.length, 1);
});

test("refresh: a failure is reported, the lock is released, and the retry waits 10 minutes", async () => {
  const dir = tempDir(cleanups);
  let now = NOW_MS;
  const fake = fakeRun("fail");
  const r = createRefresher({
    dir,
    script: "/s",
    execFile: fake.run,
    nowMs: () => now,
  });
  assert.equal(r.maybeStart(reading(null)), true);
  fake.finish();
  await settle();
  assert.equal(r.lastFailure(), "refresh failed");
  assert.equal(existsSync(join(dir, "usage.lock")), false);
  now += 3 * 60_000;
  assert.equal(
    r.maybeStart(reading(null)),
    false,
    "3 minutes later: still backing off",
  );
  now += REFRESH_RETRY_MS;
  assert.equal(
    r.maybeStart(reading(null)),
    true,
    "after the back-off it tries again",
  );
});

test("refresh: a timeout is named as such", async () => {
  const dir = tempDir(cleanups);
  const fake = fakeRun("timeout");
  const r = createRefresher({ dir, script: "/s", execFile: fake.run });
  r.maybeStart(reading(null));
  fake.finish();
  await settle();
  assert.equal(r.lastFailure(), "refresh timed out");
});

test("refresh: a lock left by a dead process is taken over after the run's timeout", () => {
  const dir = tempDir(cleanups);
  const fake = fakeRun();
  writeFileSync(join(dir, "usage.lock"), "9999");
  const fresh = createRefresher({
    dir,
    script: "/s",
    execFile: fake.run,
    nowMs: () => Date.now(),
  });
  assert.equal(
    fresh.maybeStart(reading(null)),
    false,
    "a recent lock is respected",
  );
  const later = createRefresher({
    dir,
    script: "/s",
    execFile: fake.run,
    nowMs: () => Date.now() + 10 * 60_000,
  });
  assert.equal(later.maybeStart(reading(null)), true, "an old one is stale");
});

test("refresh: a state directory that does not exist yet is created, then the run launches", () => {
  const dir = join(tempDir(cleanups), "not", "yet");
  const fake = fakeRun();
  const r = createRefresher({ dir, script: "/s", execFile: fake.run });
  assert.equal(r.maybeStart(reading(null)), true);
  assert.equal(fake.calls.length, 1);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
});

test("refresh: a lock that cannot be created is reported, not silent, and backs off", () => {
  const dir = tempDir(cleanups);
  const blocker = join(dir, "file");
  writeFileSync(blocker, "x");
  const fake = fakeRun();
  const logs: string[] = [];
  // The state "directory" is a regular file, so neither mkdir nor the lock can work.
  const r = createRefresher({ dir: blocker, script: "/s", execFile: fake.run, log: (l) => logs.push(l) });
  assert.equal(r.maybeStart(reading(null)), false);
  assert.equal(r.lastFailure(), "could not create lock");
  assert.equal(fake.calls.length, 0);
  assert.equal(logs.length, 1);
});

test("refresh: COCKPIT_PYTHON overrides default python3 interpreter", () => {
  const dir = tempDir(cleanups);
  const fake = fakeRun();
  const r = createRefresher({
    dir,
    script: "/x/usage_snapshot.py",
    env: { COCKPIT_PYTHON: "/opt/py/python3.12" },
    execFile: fake.run,
  });
  assert.equal(r.maybeStart(reading(null)), true);
  assert.equal(fake.calls[0].file, "/opt/py/python3.12");
});
