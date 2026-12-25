import assert from "node:assert/strict";
import fs, {
  chmodSync,
  mkdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, mock, test } from "node:test";
import { checkLogins } from "../server/logins";
import { NOW_MS, tempDir } from "./helpers";

const cleanups: (() => void)[] = [];
afterEach(() => {
  mock.restoreAll();
  while (cleanups.length) cleanups.pop()!();
});

const FILES = {
  claude: [".claude", ".credentials.json"],
  codex: [".codex", "auth.json"],
  opencode: [".local", "share", "opencode", "auth.json"],
  antigravity: [".gemini", "antigravity-cli", "antigravity-oauth-token"],
} as const;
type Cli = keyof typeof FILES;

const SENTINEL = "QA-SECRET-DO-NOT-READ";

/** Decoy login files with a sentinel as content, `ageDays` old. Their content must never be read. */
function home(
  cleanup: (() => void)[],
  ages: Partial<Record<Cli, number>> = {},
) {
  const dir = tempDir(cleanup);
  for (const [cli, parts] of Object.entries(FILES) as [
    Cli,
    readonly string[],
  ][]) {
    const file = join(dir, ...parts);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, SENTINEL);
    const mtime = (NOW_MS - (ages[cli] ?? 1) * 86_400_000) / 1000;
    utimesSync(file, mtime, mtime);
  }
  return dir;
}

const byCli = (h: string, extra: Partial<Record<Cli, number>> = {}) =>
  Object.fromEntries(
    checkLogins({ home: h, nowMs: NOW_MS }).map((l) => [l.cli, l]),
  );

test("recent logins are ok, with the age", () => {
  const l = byCli(home(cleanups));
  assert.deepEqual(
    Object.values(l).map((x) => x.status),
    ["ok", "ok", "ok", "ok"],
  );
  assert.equal(l.claude.ageDays, 1);
});

test("claude and antigravity go stale after 7 days, codex after 14", () => {
  const l = byCli(home(cleanups, { claude: 8, codex: 15, antigravity: 8 }));
  assert.equal(l.claude.status, "caducado");
  assert.equal(l.codex.status, "caducado");
  assert.equal(l.antigravity.status, "caducado");
  const fresh = byCli(
    home(cleanups, { claude: 6.9, codex: 13.9, antigravity: 6.9 }),
  );
  assert.deepEqual(
    [fresh.claude.status, fresh.codex.status, fresh.antigravity.status],
    ["ok", "ok", "ok"],
  );
});

test("the threshold falls at exactly 7 days", () => {
  const h = home(cleanups, { claude: 1 });
  const file = join(h, ...FILES.claude);
  const at = (secondsOver: number) => {
    const t = (NOW_MS - 7 * 86_400_000) / 1000 - secondsOver;
    utimesSync(file, t, t);
    return checkLogins({ home: h, nowMs: NOW_MS }).find(
      (l) => l.cli === "claude",
    )!.status;
  };
  assert.equal(at(-1), "ok", "7 d - 1 s");
  assert.equal(at(0), "ok", "exactly 7 d is not over the limit");
  assert.equal(at(1), "caducado", "7 d + 1 s");
});

test("opencode holds a static key: it is never stale, however old", () => {
  const l = byCli(home(cleanups, { opencode: 400 }));
  assert.equal(l.opencode.status, "ok");
  assert.equal(l.opencode.detail, "expiry not inferable from file");
});

test("missing, empty, directory and broken symlink are ausente", () => {
  const h = home(cleanups);
  writeFileSync(join(h, ...FILES.claude), "");
  const codex = join(h, ...FILES.codex);
  fs.rmSync(codex);
  mkdirSync(codex);
  const opencode = join(h, ...FILES.opencode);
  fs.rmSync(opencode);
  symlinkSync(join(h, "nowhere"), opencode);
  fs.rmSync(join(h, ...FILES.antigravity));
  const l = byCli(h);
  assert.deepEqual(
    Object.values(l).map((x) => x.status),
    ["ausente", "ausente", "ausente", "ausente"],
  );
});

test("a file nobody can read is unknown, not ok", () => {
  const h = home(cleanups);
  chmodSync(join(h, ...FILES.claude), 0o000);
  assert.equal(byCli(h).claude.status, "desconocido");
});

test("a modification time in the future gives no negative age", () => {
  const h = home(cleanups, { claude: -3 });
  const l = byCli(h);
  assert.equal(l.claude.status, "ok");
  assert.equal(l.claude.ageDays, 0);
});

test("no login file is ever opened: a spy on node:fs sees only metadata calls on them", () => {
  const h = home(cleanups, { claude: 2 });
  const opened: string[] = [];
  const watch = (
    name:
      | "openSync"
      | "readFileSync"
      | "createReadStream"
      | "copyFileSync"
      | "readSync",
  ) => {
    const real = (fs as any)[name];
    mock.method(fs as any, name, (...args: unknown[]) => {
      if (typeof args[0] === "string") opened.push(`${name}:${args[0]}`);
      return real.apply(fs, args);
    });
  };
  for (const name of [
    "openSync",
    "readFileSync",
    "createReadStream",
    "copyFileSync",
  ] as const)
    watch(name);
  const promises = fs.promises as any;
  for (const name of ["readFile", "open", "copyFile"]) {
    const real = promises[name];
    mock.method(promises, name, (...args: unknown[]) => {
      opened.push(`promises.${name}:${String(args[0])}`);
      return real.apply(promises, args);
    });
  }
  const result = checkLogins({ home: h, nowMs: NOW_MS });
  assert.equal(result.length, 4);
  assert.deepEqual(
    opened.filter((p) => p.includes(h)),
    [],
  );
  assert.doesNotMatch(JSON.stringify(result), new RegExp(SENTINEL));
  assert.doesNotMatch(
    JSON.stringify(result),
    new RegExp(h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    "paths stay out of the output",
  );
});
