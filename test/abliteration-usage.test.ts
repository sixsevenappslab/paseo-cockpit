import assert from "node:assert/strict";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import {
  ABLITERATION_CREDITS_URL,
  ABLITERATION_SOURCE_ID,
  createAbliterationUsageSource,
  parseRetryAfter,
  resolveOpenCodeAuthPath,
} from "../server/abliteration-usage";
import { NOW_MS, tempDir } from "./helpers";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function writeAuth(
  dir: string,
  payload: unknown,
  useXdg = false,
): { authPath: string; env: Record<string, string> } {
  const dataDir = useXdg
    ? join(dir, "xdg-data")
    : join(dir, ".local", "share");
  const authDir = join(dataDir, "opencode");
  mkdirSync(authDir, { recursive: true });
  const authPath = join(authDir, "auth.json");
  writeFileSync(authPath, JSON.stringify(payload));
  return {
    authPath,
    env: useXdg ? { XDG_DATA_HOME: dataDir } : { HOME: dir },
  };
}

test("resolveOpenCodeAuthPath prefers XDG_DATA_HOME and avoids fallback when omitted", () => {
  assert.equal(
    resolveOpenCodeAuthPath({ XDG_DATA_HOME: "/xdg", HOME: "/home/a" }),
    "/xdg/opencode/auth.json",
  );
  assert.equal(
    resolveOpenCodeAuthPath({ HOME: "/home/a" }),
    "/home/a/.local/share/opencode/auth.json",
  );
  assert.equal(resolveOpenCodeAuthPath({}, "/fallback"), "/fallback/.local/share/opencode/auth.json");
  assert.equal(resolveOpenCodeAuthPath({}), null);
});

test("parseRetryAfter handles seconds, HTTP dates, and invalid values", () => {
  assert.equal(
    parseRetryAfter("120", NOW_MS),
    new Date(NOW_MS + 120_000).toISOString(),
  );
  assert.equal(parseRetryAfter("0", NOW_MS), undefined);
  assert.equal(parseRetryAfter("-5", NOW_MS), undefined);
  const futureDate = new Date(NOW_MS + 60_000).toUTCString();
  assert.equal(
    parseRetryAfter(futureDate, NOW_MS),
    new Date(Date.parse(futureDate)).toISOString(),
  );
  const pastDate = new Date(NOW_MS - 60_000).toUTCString();
  assert.equal(parseRetryAfter(pastDate, NOW_MS), undefined);
  assert.equal(parseRetryAfter("not-a-date", NOW_MS), undefined);
  assert.equal(parseRetryAfter(null, NOW_MS), undefined);
});

test("global discovery reads OpenCode auth.json, falls back to ABLIT_KEY, dedups matching keys, and never exposes secrets", async () => {
  const dir = tempDir(cleanups);
  const secretA = "ak_test_secret_alpha_12345";
  const secretB = "ak_test_secret_beta_67890";
  const { authPath, env } = writeAuth(
    dir,
    { "abliteration-ai": { type: "api", key: secretA } },
    true,
  );

  // Matching auth.json and ABLIT_KEY deduplicate to a single OpenCode account.
  const sameKey = createAbliterationUsageSource({
    env: { ...env, ABLIT_KEY: secretA },
    home: dir,
  });
  assert.equal(sameKey.id, ABLITERATION_SOURCE_ID);
  assert.deepEqual(sameKey.providers, ["opencode"]);
  const deduped = await sameKey.discover({ kind: "global" });
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].harness, "OpenCode");
  assert.equal(deduped[0].provider, "opencode");
  assert.deepEqual(deduped[0].input, { kind: "opencode-auth", path: authPath });
  assert.ok(!JSON.stringify(deduped).includes(secretA));

  // Distinct ABLIT_KEY adds a second account without leaking either credential.
  const diffKey = createAbliterationUsageSource({
    env: { ...env, ABLIT_KEY: secretB },
    home: dir,
  });
  const both = await diffKey.discover({ kind: "global" });
  assert.equal(both.length, 2);
  assert.deepEqual(both[1].input, { kind: "env", varName: "ABLIT_KEY" });
  assert.equal(both[1].label, "ABLIT_KEY");
  assert.notEqual(both[0].key, both[1].key);
  assert.ok(!JSON.stringify(both).includes(secretA));
  assert.ok(!JSON.stringify(both).includes(secretB));

  // Disabled setting returns empty immediately.
  const disabled = createAbliterationUsageSource({
    env: { ...env, ABLIT_KEY: secretB },
    home: dir,
    isEnabled: () => false,
  });
  assert.deepEqual(await disabled.discover({ kind: "global" }), []);

  // Missing credentials return empty.
  const emptyDir = tempDir(cleanups);
  const none = createAbliterationUsageSource({
    env: {},
    home: emptyDir,
  });
  assert.deepEqual(await none.discover({ kind: "global" }), []);
});

test("session discovery only matches abliteration-ai OpenCode models and model-less instance scopes using scope.env", async () => {
  const daemonDir = tempDir(cleanups);
  const sessionDir = tempDir(cleanups);
  writeAuth(daemonDir, { "abliteration-ai": { key: "ak_daemon_secret" } });
  const { authPath: sessionAuthPath } = writeAuth(sessionDir, {
    "abliteration-ai": { key: "ak_session_secret" },
  });

  const source = createAbliterationUsageSource({
    env: { HOME: daemonDir, ABLIT_KEY: "ak_env_secret" },
    home: daemonDir,
  });

  // Non-opencode providers are ignored.
  assert.deepEqual(
    await source.discover({
      kind: "session",
      provider: "claude",
      model: "abliteration-ai/arlen-1",
      env: { HOME: sessionDir },
    }),
    [],
  );

  // opencode-go models are ignored so resume.ts never sees duplicate reports.
  assert.deepEqual(
    await source.discover({
      kind: "session",
      provider: "opencode",
      model: "opencode-go/glm-5.3",
      env: { HOME: sessionDir },
    }),
    [],
  );

  // Session scope with no HOME/XDG_DATA_HOME must NOT fall back to daemon store.
  assert.deepEqual(
    await source.discover({
      kind: "session",
      provider: "opencode",
      model: "abliteration-ai/arlen-1",
      env: {},
    }),
    [],
  );

  // Matching abliteration-ai model resolves session store only.
  const matched = await source.discover({
    kind: "session",
    provider: "opencode",
    model: "abliteration-ai/arlen-1",
    env: { HOME: sessionDir },
  });
  assert.equal(matched.length, 1);
  assert.deepEqual(matched[0].input, {
    kind: "opencode-auth",
    path: sessionAuthPath,
  });

  // Model-less provider instance scope discovers from scope.env.
  const instanceScope = await source.discover({
    kind: "session",
    provider: "opencode",
    env: { HOME: sessionDir },
  });
  assert.equal(instanceScope.length, 1);
  assert.deepEqual(instanceScope[0].input, {
    kind: "opencode-auth",
    path: sessionAuthPath,
  });

  // Session scope without auth.json falls back to ABLIT_KEY only when it matches daemon env.
  const emptySessionDir = tempDir(cleanups);
  const envMatched = await source.discover({
    kind: "session",
    provider: "opencode",
    model: "abliteration-ai/arlen-1",
    env: { HOME: emptySessionDir, ABLIT_KEY: "ak_env_secret" },
  });
  assert.equal(envMatched.length, 1);
  assert.deepEqual(envMatched[0].input, {
    kind: "env",
    varName: "ABLIT_KEY",
  });
  assert.ok(!JSON.stringify(envMatched).includes("ak_env_secret"));

  assert.deepEqual(
    await source.discover({
      kind: "session",
      provider: "opencode",
      model: "abliteration-ai/arlen-1",
      env: { HOME: emptySessionDir, ABLIT_KEY: "ak_other_secret" },
    }),
    [],
  );
});

test("fetch parses USD credits, computes tone and clamps remaining balance at zero", async () => {
  const dir = tempDir(cleanups);
  const apiKey = "ak_live_test_key_never_logged";
  const { authPath } = writeAuth(dir, {
    "abliteration-ai": { key: apiKey },
  });
  let seenAuth = "";
  let seenUrl = "";

  const makeSource = (body: unknown) =>
    createAbliterationUsageSource({
      env: {},
      home: dir,
      fetchImpl: async (url, init) => {
        seenUrl = String(url);
        seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

  const okReport = await makeSource({
    data: { total_credits: 20, total_usage: 2.69 },
  }).fetch({ kind: "opencode-auth", path: authPath });
  assert.equal(seenUrl, ABLITERATION_CREDITS_URL);
  assert.equal(seenAuth, `Bearer ${apiKey}`);
  assert.ok(!JSON.stringify(okReport).includes(apiKey));
  assert.deepEqual(okReport, {
    status: "available",
    windows: [],
    balances: [
      {
        id: "credits",
        label: "Credits",
        shortLabel: "",
        used: 2.69,
        remaining: 17.31,
        limit: 20,
        unit: "usd",
        tone: "ok",
      },
    ],
  });

  const warnReport = await makeSource({
    data: { total_credits: 20, total_usage: 16 },
  }).fetch({ kind: "opencode-auth", path: authPath });
  assert.equal(warnReport.status, "available");
  if (warnReport.status === "available") {
    assert.equal(warnReport.balances?.[0].tone, "warning");
  }

  const overReport = await makeSource({
    data: { total_credits: 20, total_usage: 25 },
  }).fetch({ kind: "opencode-auth", path: authPath });
  assert.equal(overReport.status, "available");
  if (overReport.status === "available") {
    assert.equal(overReport.balances?.[0].remaining, 0);
    assert.equal(overReport.balances?.[0].tone, "danger");
  }

  const noLimitReport = await makeSource({
    data: { total_credits: 0, total_usage: 0 },
  }).fetch({ kind: "opencode-auth", path: authPath });
  assert.equal(noLimitReport.status, "available");
  if (noLimitReport.status === "available") {
    assert.equal(noLimitReport.balances?.[0].limit, null);
    assert.equal(noLimitReport.balances?.[0].remaining, 0);
    assert.equal(noLimitReport.balances?.[0].tone, "danger");
  }
});

test("fetch maps HTTP errors, rate limits, invalid JSON, timeout, missing credential, and disabled state", async () => {
  const dir = tempDir(cleanups);
  const { authPath } = writeAuth(dir, {
    "abliteration-ai": { key: "ak_err_test" },
  });

  const authErr = await createAbliterationUsageSource({
    fetchImpl: async () => new Response("", { status: 401 }),
  }).fetch({ kind: "opencode-auth", path: authPath });
  assert.deepEqual(authErr, {
    status: "unavailable",
    problem: { kind: "rejected", status: 401, refreshedBy: "opencode" },
  });

  const envAuthErr = await createAbliterationUsageSource({
    env: { ABLIT_KEY: "ak_env_err" },
    fetchImpl: async () => new Response("", { status: 403 }),
  }).fetch({ kind: "env", varName: "ABLIT_KEY" });
  assert.deepEqual(envAuthErr, {
    status: "unavailable",
    problem: { kind: "rejected", status: 403 },
  });

  const rateLimited = await createAbliterationUsageSource({
    nowMs: () => NOW_MS,
    fetchImpl: async () =>
      new Response("", { status: 429, headers: { "Retry-After": "30" } }),
  }).fetch({ kind: "opencode-auth", path: authPath });
  assert.deepEqual(rateLimited, {
    status: "error",
    error: "Rate limited by abliteration.ai",
    retryAt: new Date(NOW_MS + 30_000).toISOString(),
  });

  const unavailable503 = await createAbliterationUsageSource({
    nowMs: () => NOW_MS,
    fetchImpl: async () =>
      new Response("", { status: 503, headers: { "Retry-After": "60" } }),
  }).fetch({ kind: "opencode-auth", path: authPath });
  assert.deepEqual(unavailable503, {
    status: "error",
    error: "Credit balance temporarily unavailable",
    retryAt: new Date(NOW_MS + 60_000).toISOString(),
  });

  const badJson = await createAbliterationUsageSource({
    fetchImpl: async () => new Response("{broken", { status: 200 }),
  }).fetch({ kind: "opencode-auth", path: authPath });
  assert.equal(badJson.status, "error");

  const timedOut = await createAbliterationUsageSource({
    fetchImpl: async () => {
      const err = new Error("aborted");
      err.name = "TimeoutError";
      throw err;
    },
  }).fetch({ kind: "opencode-auth", path: authPath });
  assert.deepEqual(timedOut, {
    status: "error",
    error: "Timed out querying abliteration.ai",
  });

  // Timeout must stay active while reading the HTTP response body.
  const stalledBody = await createAbliterationUsageSource({
    timeoutMs: 15,
    fetchImpl: async (_url, init) => {
      const signal = init?.signal;
      return {
        status: 200,
        ok: true,
        headers: new Headers(),
        json: () =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(
              () => resolve({ data: { total_credits: 20, total_usage: 1 } }),
              150,
            );
            signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
              },
              { once: true },
            );
          }),
      } as Response;
    },
  }).fetch({ kind: "opencode-auth", path: authPath });
  assert.deepEqual(stalledBody, {
    status: "error",
    error: "Timed out querying abliteration.ai",
  });

  const disabledReport = await createAbliterationUsageSource({
    isEnabled: () => false,
  }).fetch({ kind: "opencode-auth", path: authPath });
  assert.deepEqual(disabledReport, {
    status: "unavailable",
    problem: { kind: "no_quota", detail: "Disabled in Cockpit settings" },
  });

  unlinkSync(authPath);
  await assert.rejects(
    createAbliterationUsageSource().fetch({
      kind: "opencode-auth",
      path: authPath,
    }),
    /credential not found/i,
  );
});
