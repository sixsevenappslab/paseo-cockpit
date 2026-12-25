import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { realExecFile, type ExecFileFn } from "./exec";
import { githubRepository } from "./session-digest";
import type { PullRequestT } from "../shared/cockpit";

export interface GitContextT {
  repo: string | null;
  /** null on the default branch or a detached HEAD: only side branches are worth showing */
  branch: string | null;
  pr: PullRequestT | null;
}

const TAIL_BYTES = 512 * 1024;
const DEFAULT_BRANCHES = new Set(["main", "master"]);
const CWD_FIELD = /"cwd":"((?:[^"\\]|\\.)*)"/g;

/** Last top-level `"cwd"` in a transcript tail. Escaped copies inside tool output never match. */
export function lastCwd(tail: string): string | null {
  let last: string | null = null;
  for (const match of tail.matchAll(CWD_FIELD)) last = match[1];
  if (last === null) return null;
  try {
    return JSON.parse(`"${last}"`) as string;
  } catch {
    return null;
  }
}

async function readTail(file: string): Promise<string> {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

function parsePullRequest(stdout: string): PullRequestT | null {
  const [first] = JSON.parse(stdout) as {
    number?: unknown;
    state?: unknown;
    isDraft?: unknown;
  }[];
  if (!first || typeof first.number !== "number") return null;
  const state =
    first.state === "MERGED"
      ? "merged"
      : first.state === "CLOSED"
        ? "closed"
        : first.isDraft === true
          ? "draft"
          : "open";
  return { number: first.number, state };
}

/**
 * Where a session really works: Claude Code agents `cd` into worktrees, so the last cwd of their
 * transcript beats the agent's start directory. Repo and branch come from that directory; the PR
 * from `gh` for side branches only. Every lookup is cached and fails alone.
 */
export function createGitContext(
  options: {
    execFile?: ExecFileFn;
    nowMs?: () => number;
    claudeProjects?: string;
    readClaudeTranscripts?: boolean | (() => boolean);
    queryGitHubPr?: boolean | (() => boolean);
  } = {},
) {
  const run = options.execFile ?? realExecFile;
  const now = options.nowMs ?? Date.now;
  const projects =
    options.claudeProjects ?? join(homedir(), ".claude", "projects");
  const shouldReadTranscripts = () =>
    typeof options.readClaudeTranscripts === "function"
      ? options.readClaudeTranscripts()
      : (options.readClaudeTranscripts ?? false);
  const shouldQueryPr = () =>
    typeof options.queryGitHubPr === "function"
      ? options.queryGitHubPr()
      : (options.queryGitHubPr ?? true);
  const transcripts = new Map<string, { until: number; file: string | null }>();
  const cwds = new Map<string, { mtimeMs: number; cwd: string | null }>();
  const dirs = new Map<
    string,
    { until: number; info: { repo: string | null; branch: string } | null }
  >();
  const prs = new Map<string, { until: number; pr: PullRequestT | null }>();

  const remember = <V>(map: Map<string, V>, key: string, value: V) => {
    if (map.size >= 200) map.delete(map.keys().next().value!);
    map.set(key, value);
  };
  // Twenty agents in one repo ask the same question in the same poll: one process answers.
  const inFlight = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const existing = inFlight.get(key) as Promise<T> | undefined;
    if (existing) return existing;
    const promise = work().finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    return promise;
  };

  async function transcriptCwd(sessionId: string): Promise<string | null> {
    let found = transcripts.get(sessionId);
    if (!found || (found.file === null && found.until <= now())) {
      let file: string | null = null;
      for (const dir of await readdir(projects).catch(() => [])) {
        const candidate = join(projects, dir, `${sessionId}.jsonl`);
        if (
          await stat(candidate).then(
            () => true,
            () => false,
          )
        ) {
          file = candidate;
          break;
        }
      }
      found = { until: now() + 60_000, file };
      remember(transcripts, sessionId, found);
    }
    if (!found.file) return null;
    const file = found.file;
    const { mtimeMs } = await stat(file).catch((err) => {
      // A moved or archived transcript is looked up again on the next poll.
      transcripts.delete(sessionId);
      throw err;
    });
    const cached = cwds.get(file);
    if (cached?.mtimeMs === mtimeMs) return cached.cwd;
    const cwd = lastCwd(await readTail(file));
    remember(cwds, file, { mtimeMs, cwd });
    return cwd;
  }

  async function gitInfo(dir: string) {
    const cached = dirs.get(dir);
    if (cached && cached.until > now()) return cached.info;
    return once(`dir:${dir}`, () => readGitInfo(dir));
  }

  async function readGitInfo(dir: string) {
    let info: { repo: string | null; branch: string } | null = null;
    try {
      const head = await run(
        "git",
        ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"],
        {
          timeout: 1000,
          maxBuffer: 8192,
        },
      );
      const remote = await run(
        "git",
        ["-C", dir, "remote", "get-url", "origin"],
        {
          timeout: 1000,
          maxBuffer: 8192,
        },
      ).catch(() => ({ stdout: "" }));
      info = {
        repo: githubRepository(remote.stdout.trim()),
        branch: head.stdout.trim(),
      };
    } catch {
      /* Deleted worktrees and non-Git paths fall through to the next candidate. */
    }
    remember(dirs, dir, { until: now() + 30_000, info });
    return info;
  }

  async function pullRequest(repo: string, branch: string) {
    const key = `${repo}#${branch}`;
    const cached = prs.get(key);
    if (cached && cached.until > now()) return cached.pr;
    return once(`pr:${key}`, () => readPullRequest(key, repo, branch));
  }

  async function readPullRequest(key: string, repo: string, branch: string) {
    // A failed `gh` (network, rate limit) keeps the last known PR instead of hiding it.
    let pr: PullRequestT | null = prs.get(key)?.pr ?? null,
      ok = true;
    try {
      const { stdout } = await run(
        "gh",
        [
          "pr",
          "list",
          // One argv each: a branch named "-x" can never read as a flag.
          `--repo=${repo}`,
          `--head=${branch}`,
          "--state",
          "all",
          "--limit",
          "1",
          "--json",
          "number,state,isDraft",
        ],
        { timeout: 5000, maxBuffer: 16384 },
      );
      pr = parsePullRequest(stdout);
    } catch {
      ok = false;
    }
    remember(prs, key, { until: now() + (ok ? 120_000 : 60_000), pr });
    return pr;
  }

  return async (agent: {
    cwd: string | null;
    provider: string | null;
    sessionId: string | null;
  }): Promise<GitContextT> => {
    // TODO(2026-11-11): Codex runs commands with a per-call workdir; read it from its rollout too.
    const recent =
      shouldReadTranscripts() &&
      agent.provider === "claude" &&
      agent.sessionId
        ? await transcriptCwd(agent.sessionId).catch(() => null)
        : null;
    for (const dir of [recent, agent.cwd]) {
      if (!dir) continue;
      const info = await gitInfo(dir);
      if (!info) continue;
      const branch =
        info.branch === "HEAD" || DEFAULT_BRANCHES.has(info.branch)
          ? null
          : info.branch;
      return {
        repo: info.repo,
        branch,
        pr:
          shouldQueryPr() && info.repo && branch
            ? await pullRequest(info.repo, branch)
            : null,
      };
    }
    return { repo: null, branch: null, pr: null };
  };
}
