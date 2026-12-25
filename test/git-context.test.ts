import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createGitContext, lastCwd } from "../server/git-context";

test("lastCwd takes the last top-level cwd and ignores escaped copies in tool output", () => {
  const tail = [
    '{"cwd":"/home/a","type":"user"}',
    '{"type":"user","message":"{\\"cwd\\":\\"/fake\\"}","cwd":"/wt/x"}',
    '{"type":"tool","content":"\\"cwd\\":\\"/also-fake\\""}',
  ].join("\n");
  assert.equal(lastCwd(tail), "/wt/x");
  // Sibling keys such as "live_cwd" must not win; escapes inside the value are decoded.
  assert.equal(lastCwd('{"cwd":"/wt/x","live_cwd":"/other"}'), "/wt/x");
  assert.equal(lastCwd('{"cwd":"/a\\"b"}'), '/a"b');
  assert.equal(lastCwd("no cwd here"), null);
});

async function projectsWith(sessionId: string, lines: string[]) {
  const root = await mkdtemp(join(tmpdir(), "cockpit-git-"));
  await mkdir(join(root, "-home-dev"));
  await writeFile(
    join(root, "-home-dev", `${sessionId}.jsonl`),
    lines.join("\n"),
  );
  return root;
}

test("git context follows a Claude session into its worktree and finds the PR", async () => {
  const projects = await projectsWith("s1", [
    '{"cwd":"/home/dev"}',
    '{"cwd":"/wt/feature/sub"}',
  ]);
  const calls: string[] = [];
  const read = createGitContext({
    claudeProjects: projects,
    readClaudeTranscripts: true,
    execFile: async (file, args) => {
      calls.push(`${file} ${args.join(" ")}`);
      if (file === "gh")
        return {
          stdout: '[{"number":677,"state":"OPEN","isDraft":false}]',
        };
      if (args[2] === "rev-parse")
        return {
          stdout: args[1] === "/wt/feature/sub" ? "feat/x\n" : "main\n",
        };
      return { stdout: "git@github.com:owner/repo.git\n" };
    },
  });
  const ctx = await read({
    cwd: "/home/dev",
    provider: "claude",
    sessionId: "s1",
  });
  assert.deepEqual(ctx, {
    repo: "owner/repo",
    branch: "feat/x",
    pr: { number: 677, state: "open" },
  });
  await read({ cwd: "/home/dev", provider: "claude", sessionId: "s1" });
  assert.equal(calls.filter((c) => c.startsWith("gh ")).length, 1);
  assert.ok(
    calls.includes(
      "gh pr list --repo=owner/repo --head=feat/x --state all --limit 1 --json number,state,isDraft",
    ),
  );
});

test("default branch hides branch and PR; a deleted worktree falls back to the agent cwd", async () => {
  const projects = await projectsWith("s2", ['{"cwd":"/wt/gone"}']);
  let gh = 0;
  const read = createGitContext({
    claudeProjects: projects,
    readClaudeTranscripts: true,
    execFile: async (file, args) => {
      if (file === "gh") {
        gh++;
        return { stdout: "[]" };
      }
      if (args[1] === "/wt/gone") throw Error("no such directory");
      if (args[2] === "rev-parse") return { stdout: "main\n" };
      return { stdout: "https://github.com/owner/repo.git\n" };
    },
  });
  assert.deepEqual(
    await read({ cwd: "/repo", provider: "claude", sessionId: "s2" }),
    { repo: "owner/repo", branch: null, pr: null },
  );
  assert.equal(gh, 0);
});

test("non-Claude agents use their own cwd and map merged, draft and closed PRs", async () => {
  for (const [raw, state] of [
    ['{"number":1,"state":"MERGED","isDraft":false}', "merged"],
    ['{"number":1,"state":"OPEN","isDraft":true}', "draft"],
    ['{"number":1,"state":"CLOSED","isDraft":false}', "closed"],
  ] as const) {
    const read = createGitContext({
      claudeProjects: "/nonexistent",
      execFile: async (file, args) => {
        if (file === "gh") return { stdout: `[${raw}]` };
        if (args[2] === "rev-parse") return { stdout: "fix/y\n" };
        return { stdout: "git@github.com:owner/repo.git\n" };
      },
    });
    const ctx = await read({ cwd: "/repo", provider: "codex", sessionId: "c" });
    assert.equal(ctx.pr?.state, state);
  }
});

test("concurrent agents share one git and one gh call; a failed gh keeps the last PR", async () => {
  let git = 0,
    gh = 0,
    clock = 0,
    ghFails = false;
  const read = createGitContext({
    claudeProjects: "/nonexistent",
    nowMs: () => clock,
    execFile: async (file, args) => {
      if (file === "gh") {
        gh++;
        if (ghFails) throw Error("rate limited");
        return { stdout: '[{"number":9,"state":"OPEN","isDraft":false}]' };
      }
      git++;
      if (args[2] === "rev-parse") return { stdout: "feat/z\n" };
      return { stdout: "git@github.com:owner/repo.git\n" };
    },
  });
  const agent = { cwd: "/repo", provider: "codex", sessionId: null };
  const all = await Promise.all(Array.from({ length: 5 }, () => read(agent)));
  assert.ok(all.every((ctx) => ctx.pr?.number === 9));
  assert.equal(git, 2);
  assert.equal(gh, 1);
  clock += 10 * 60_000;
  ghFails = true;
  assert.equal((await read(agent)).pr?.number, 9);
  assert.equal(gh, 2);
});

test("defaults skip Claude transcripts; queryGitHubPr false skips gh while keeping repo and branch", async () => {
  const projects = await projectsWith("s-default", [
    '{"cwd":"/wt/should-not-be-read"}',
  ]);
  const calls: string[] = [];
  const read = createGitContext({
    claudeProjects: projects,
    queryGitHubPr: false,
    execFile: async (file, args) => {
      calls.push(`${file} ${args.join(" ")}`);
      if (args[2] === "rev-parse") return { stdout: "feat/local-only\n" };
      return { stdout: "git@github.com:owner/repo.git\n" };
    },
  });
  const ctx = await read({
    cwd: "/agent/cwd",
    provider: "claude",
    sessionId: "s-default",
  });
  assert.deepEqual(ctx, {
    repo: "owner/repo",
    branch: "feat/local-only",
    pr: null,
  });
  assert.ok(calls.every((c) => !c.includes("/wt/should-not-be-read")));
  assert.ok(calls.every((c) => !c.startsWith("gh ")));
});
