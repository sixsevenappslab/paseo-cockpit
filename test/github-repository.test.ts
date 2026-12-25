import assert from "node:assert/strict";
import { test } from "node:test";
import { createGitHubRepository } from "../server/github-repository";

test("missing SDK remote falls back to read-only Git metadata, sanitizes, caches and isolates failures", async () => {
  let calls = 0;
  const read = createGitHubRepository({
    execFile: async (file, args, options) => {
      calls++;
      assert.equal(file, "git");
      assert.equal(options.timeout, 1000);
      assert.deepEqual(args.slice(0, 1), ["-C"]);
      assert.deepEqual(args.slice(2), ["remote", "get-url", "origin"]);
      if (args[1] === "/not a repo") throw Error("not a repository");
      return { stdout: "https://token@github.com/owner/repo.git\n" };
    },
  });
  assert.equal(await read("/repo"), "owner/repo");
  assert.equal(await read("/repo"), "owner/repo");
  assert.equal(calls, 1);
  assert.equal(await read("/not a repo"), null);
});
