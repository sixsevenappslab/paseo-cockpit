import { githubRepository } from "./session-digest";
import { realExecFile, type ExecFileFn } from "./exec";

export function createGitHubRepository(
  options: { execFile?: ExecFileFn; nowMs?: () => number } = {},
) {
  const run = options.execFile ?? realExecFile;
  const now = options.nowMs ?? Date.now;
  const cache = new Map<string, { until: number; repo: string | null }>();
  const pending = new Map<string, Promise<string | null>>();
  return (cwd: string): Promise<string | null> => {
    const cached = cache.get(cwd);
    if (cached && cached.until > now()) return Promise.resolve(cached.repo);
    const existing = pending.get(cwd);
    if (existing) return existing;
    const promise = (async () => {
      let repo: string | null = null;
      try {
        const { stdout } = await run(
          "git",
          ["-C", cwd, "remote", "get-url", "origin"],
          { timeout: 1000, maxBuffer: 8192 },
        );
        repo = githubRepository(stdout.trim());
      } catch {
        /* Missing remotes and non-Git paths stay unknown. */
      }
      if (cache.size >= 200) cache.delete(cache.keys().next().value!);
      cache.set(cwd, { until: now() + 60_000, repo });
      return repo;
    })().finally(() => pending.delete(cwd));
    pending.set(cwd, promise);
    return promise;
  };
}
