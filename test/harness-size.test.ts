import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { measureHarness } from "../server/harness-size";
import { HarnessSize } from "../shared/cockpit";
import { tempDir } from "./helpers";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function skill(root: string, harness: string, name: string) {
  mkdirSync(join(root, harness, "skills", name), { recursive: true });
  writeFileSync(join(root, harness, "skills", name, "SKILL.md"), "---\n---\n");
}

function tree(): string {
  const root = tempDir(cleanups);
  for (const h of ["claude", "codex", "opencode", "antigravity"])
    mkdirSync(join(root, h, "skills"), { recursive: true });
  writeFileSync(join(root, "claude", "CLAUDE.md"), "x".repeat(100));
  writeFileSync(join(root, "codex", "AGENTS.md"), "x".repeat(200));
  writeFileSync(join(root, "opencode", "AGENTS.md"), "x".repeat(300));
  writeFileSync(join(root, "antigravity", "GEMINI.md"), "x".repeat(400));
  skill(root, "claude", "a");
  skill(root, "claude", "b");
  skill(root, "codex", "a");
  skill(root, "antigravity", "a");
  writeFileSync(
    join(root, "claude", "settings.snapshot.json"),
    JSON.stringify({
      hooks: {
        PreToolUse: [
          { hooks: [{ command: "a" }, { command: "b" }] },
          { hooks: [{ command: "c" }] },
        ],
        Stop: [{ hooks: [{ command: "d" }] }],
      },
    }),
  );
  writeFileSync(
    join(root, "codex", "hooks.json"),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: "x" }] }] } }),
  );
  return root;
}

const by = (root: string) =>
  Object.fromEntries(measureHarness(root).map((h) => [h.harness, h]));

test("sizes, skills and registered hooks (commands, not files) match the fabricated tree", () => {
  const h = by(tree());
  assert.deepEqual(
    [h.claude.instructionsBytes, h.claude.skills, h.claude.hooks],
    [100, 2, 4],
  );
  assert.deepEqual(
    [h.codex.instructionsBytes, h.codex.skills, h.codex.hooks],
    [200, 1, 1],
  );
  assert.deepEqual(
    [h.opencode.instructionsBytes, h.opencode.skills, h.opencode.hooks],
    [300, 0, 0],
  );
  assert.equal(h.opencode.hooksSupported, false);
  assert.deepEqual(
    [
      h.antigravity.instructionsFile,
      h.antigravity.instructionsBytes,
      h.antigravity.skills,
      h.antigravity.hooks,
      h.antigravity.hooksSupported,
    ],
    ["GEMINI.md", 400, 1, 0, false],
  );
  assert.equal(HarnessSize.safeParse(h.antigravity).success, true);
  assert.equal(h.claude.hooksSupported, true);
  assert.ok(Object.values(h).every((x) => x.status === "ok"));
});

test("codex hooks.json may keep the groups at the root", () => {
  const root = tree();
  writeFileSync(
    join(root, "codex", "hooks.json"),
    JSON.stringify({ Stop: [{ hooks: [{ command: "x" }, { command: "y" }] }] }),
  );
  assert.equal(by(root).codex.hooks, 2);
});

test("skills are followed through symlinks; a broken one does not count", () => {
  const root = tree();
  mkdirSync(join(root, "shared", "real"), { recursive: true });
  writeFileSync(join(root, "shared", "real", "SKILL.md"), "");
  symlinkSync(
    join(root, "shared", "real"),
    join(root, "codex", "skills", "linked"),
  );
  symlinkSync(
    join(root, "shared", "gone"),
    join(root, "codex", "skills", "broken"),
  );
  mkdirSync(join(root, "codex", "skills", "no-skill-md"));
  assert.equal(by(root).codex.skills, 2);
});

test("a symlinked instructions file is followed", () => {
  const root = tree();
  writeFileSync(join(root, "shared.md"), "y".repeat(7));
  symlinkSync(
    join(root, "shared.md"),
    join(root, "opencode", "AGENTS.md").replace("AGENTS.md", "AGENTS-link.md"),
  );
  writeFileSync(join(root, "other.md"), "z".repeat(9));
  // replace AGENTS.md by a symlink
  const { rmSync } = require("node:fs") as typeof import("node:fs");
  rmSync(join(root, "opencode", "AGENTS.md"));
  symlinkSync(join(root, "other.md"), join(root, "opencode", "AGENTS.md"));
  assert.equal(by(root).opencode.instructionsBytes, 9);
});

test("a broken instructions symlink, bad JSON or a missing key makes only that harness unknown", () => {
  const root = tree();
  const { rmSync } = require("node:fs") as typeof import("node:fs");
  rmSync(join(root, "opencode", "AGENTS.md"));
  symlinkSync(join(root, "missing.md"), join(root, "opencode", "AGENTS.md"));
  writeFileSync(join(root, "claude", "settings.snapshot.json"), "{not json");
  writeFileSync(
    join(root, "codex", "hooks.json"),
    JSON.stringify({ hooks: [] }),
  );
  const h = by(root);
  assert.equal(h.opencode.status, "unknown");
  assert.equal(h.opencode.instructionsBytes, null, "no made-up zero");
  assert.equal(h.claude.status, "unknown");
  assert.equal(h.claude.hooks, null);
  assert.equal(h.claude.skills, 2, "what could be measured is still reported");
  assert.equal(h.codex.status, "unknown");
});

test("a missing root makes every harness unknown", () => {
  const h = measureHarness(join(tempDir(cleanups), "nope"));
  assert.ok(h.every((x) => x.status === "unknown"));
});

test("hooks: a root with no hooks key and no event list is unknown, an explicit empty object is a real zero", () => {
  const root = tree();
  writeFileSync(
    join(root, "codex", "hooks.json"),
    JSON.stringify({ unrelated: 1 }),
  );
  assert.equal(by(root).codex.status, "unknown");
  assert.equal(by(root).codex.hooks, null);
  writeFileSync(
    join(root, "codex", "hooks.json"),
    JSON.stringify({ hooks: {} }),
  );
  assert.equal(by(root).codex.hooks, 0);
  assert.equal(by(root).codex.status, "ok");
});

test("unified root falls back from settings.snapshot.json to settings.json for claude", () => {
  const root = tree();
  const { rmSync } = require("node:fs") as typeof import("node:fs");
  rmSync(join(root, "claude", "settings.snapshot.json"));
  writeFileSync(
    join(root, "claude", "settings.json"),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: "x" }] }] } }),
  );
  assert.equal(by(root).claude.hooks, 1);
  assert.equal(by(root).claude.status, "ok");
});

test("standard user-home mode measures standard directories and marks missing harnesses absent", () => {
  const home = tempDir(cleanups);
  const xdgConfig = join(tempDir(cleanups), "xdg-cfg");
  mkdirSync(join(home, ".claude", "skills", "s1"), { recursive: true });
  writeFileSync(join(home, ".claude", "skills", "s1", "SKILL.md"), "");
  writeFileSync(join(home, ".claude", "CLAUDE.md"), "a".repeat(120));
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: "h" }] }] } }),
  );
  mkdirSync(join(xdgConfig, "opencode"), { recursive: true });
  writeFileSync(join(xdgConfig, "opencode", "AGENTS.md"), "b".repeat(80));
  mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
  writeFileSync(join(home, ".gemini", "antigravity-cli", "GEMINI.md"), "c".repeat(40));

  const res = Object.fromEntries(
    measureHarness({ home, env: { XDG_CONFIG_HOME: xdgConfig } }).map((h) => [
      h.harness,
      h,
    ]),
  );
  assert.deepEqual(
    [res.claude.status, res.claude.instructionsBytes, res.claude.skills, res.claude.hooks],
    ["ok", 120, 1, 1],
  );
  assert.deepEqual([res.codex.status, res.codex.detail], ["absent", "not installed"]);
  assert.deepEqual(
    [res.opencode.status, res.opencode.instructionsBytes, res.opencode.skills, res.opencode.hooks],
    ["ok", 80, 0, 0],
  );
  assert.deepEqual(
    [res.antigravity.status, res.antigravity.instructionsBytes, res.antigravity.skills, res.antigravity.hooks],
    ["ok", 40, 0, 0],
  );
  assert.ok(Object.values(res).every((entry) => HarnessSize.safeParse(entry).success));
});

test("standard user-home mode allows missing optional files and reports broken symlink or bad JSON", () => {
  const home = tempDir(cleanups);
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ theme: "dark" }));
  const clean = Object.fromEntries(
    measureHarness({ home, env: {} }).map((h) => [h.harness, h]),
  );
  assert.deepEqual(
    [clean.claude.status, clean.claude.instructionsBytes, clean.claude.skills, clean.claude.hooks],
    ["ok", null, 0, 0],
  );

  symlinkSync(join(home, "missing.md"), join(home, ".claude", "CLAUDE.md"));
  writeFileSync(join(home, ".claude", "settings.json"), "{bad");
  const broken = Object.fromEntries(
    measureHarness({ home, env: {} }).map((h) => [h.harness, h]),
  );
  assert.equal(broken.claude.status, "unknown");
  assert.equal(broken.claude.instructionsBytes, null);
  assert.equal(broken.claude.hooks, null);
  assert.equal(broken.codex.status, "absent");
});

test("standard mode distinguishes file, broken symlink, EACCES and valid symlink base dirs", () => {
  const home = tempDir(cleanups);
  const realCodex = join(tempDir(cleanups), "real-codex");
  mkdirSync(realCodex, { recursive: true });
  writeFileSync(join(realCodex, "AGENTS.md"), "abc");

  writeFileSync(join(home, ".claude"), "not a directory");
  symlinkSync(join(realCodex), join(home, ".codex"));
  symlinkSync(join(home, "missing-dir"), join(home, ".gemini"));

  const res = Object.fromEntries(
    measureHarness({ home, env: { XDG_CONFIG_HOME: join(home, "xdg") } }).map(
      (h) => [h.harness, h],
    ),
  );
  assert.equal(res.claude.status, "unknown");
  assert.equal(res.codex.status, "ok");
  assert.equal(res.codex.instructionsBytes, 3);
  assert.equal(res.opencode.status, "absent");
  assert.equal(res.antigravity.status, "unknown");

  // EACCES on parent directory when running non-root should yield unknown, never absent.
  const lockedHome = tempDir(cleanups);
  const lockedParent = join(lockedHome, ".gemini");
  mkdirSync(join(lockedParent, "antigravity-cli"), { recursive: true });
  chmodSync(lockedParent, 0o000);
  cleanups.push(() => chmodSync(lockedParent, 0o700));
  const eaccesRes = Object.fromEntries(
    measureHarness({ home: lockedHome, env: { XDG_CONFIG_HOME: join(lockedHome, "xdg") } }).map(
      (h) => [h.harness, h],
    ),
  );
  if (typeof process.getuid === "function" && process.getuid() !== 0) {
    assert.equal(eaccesRes.antigravity.status, "unknown");
  }
});

test("instructions directory is marked unknown in both modes; unified claude settings.json allows missing hooks key", () => {
  const root = tree();
  rmSync(join(root, "claude", "CLAUDE.md"));
  mkdirSync(join(root, "claude", "CLAUDE.md"));
  rmSync(join(root, "claude", "settings.snapshot.json"));
  writeFileSync(join(root, "claude", "settings.json"), JSON.stringify({ theme: "dark" }));
  const unified = by(root);
  assert.equal(unified.claude.status, "unknown");
  assert.equal(unified.claude.instructionsBytes, null);
  assert.equal(unified.claude.hooks, 0);

  const home = tempDir(cleanups);
  mkdirSync(join(home, ".claude", "CLAUDE.md"), { recursive: true });
  const standard = Object.fromEntries(
    measureHarness({ home, env: { XDG_CONFIG_HOME: join(home, "xdg") } }).map(
      (h) => [h.harness, h],
    ),
  );
  assert.equal(standard.claude.status, "unknown");
  assert.equal(standard.claude.instructionsBytes, null);
});
