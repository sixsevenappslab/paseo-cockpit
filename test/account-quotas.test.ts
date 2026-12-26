import assert from "node:assert/strict";
import { test } from "node:test";
import { createAccountQuotas } from "../server/account-quotas";
import {
  accountBalanceView,
  accountWindowView,
  quotaHarness,
} from "../client/model";
import { NOW_MS } from "./helpers";

const entry = (id = "claude:a", usedPct: number | null = 0) => ({
  id,
  sourceId: "claude",
  sourceLabel: "Claude",
  account: { label: "A" },
  fetchedAt: new Date(NOW_MS).toISOString(),
  input: { secret: "must not be returned" },
  icon: "unused",
  report: {
    status: "available",
    planLabel: "Max",
    windows: [
      {
        id: "weekly",
        label: "Weekly",
        usedPct,
        remainingPct: usedPct === null ? null : 100 - usedPct,
        resetsAt: new Date(NOW_MS + 3600_000).toISOString(),
      },
    ],
  },
});

test("official accounts keep zero, multiple accounts and windows without exposing login inputs", async () => {
  let calls = 0;
  const read = createAccountQuotas({
    paseoHome: "/tmp/host with spaces",
    cli: { file: "paseo", prefixArgs: [] },
    nowMs: () => NOW_MS,
    execFile: async (file, args, options) => {
      calls++;
      assert.equal(file, "paseo");
      assert.deepEqual(args, [
        "usage",
        "--json",
        "--home",
        "/tmp/host with spaces",
      ]);
      assert.equal(options.timeout, 8000);
      return { stdout: JSON.stringify([entry(), entry("claude:b", 96)]) };
    },
  });
  const [a, b] = await Promise.all([read(), read()]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  assert.equal(a.reports.length, 2);
  assert.equal(a.reports[0].windows[0].usedPct, 0);
  assert.equal(a.reports[1].windows[0].usedPct, 96);
  assert.ok(!JSON.stringify(a).includes("secret"));
  assert.ok(!JSON.stringify(a).includes("icon"));
  await read();
  assert.equal(calls, 1);
});

test("bad entries and failed sources remain independent; retries recover after backoff", async () => {
  let now = NOW_MS,
    calls = 0;
  const read = createAccountQuotas({
    paseoHome: "/tmp/host",
    nowMs: () => now,
    execFile: async () => {
      calls++;
      if (calls === 1)
        throw new Error("timeout with sensitive command details");
      return {
        stdout: JSON.stringify([
          entry(),
          { bad: true },
          {
            ...entry("expired"),
            report: { status: "unavailable", problem: { kind: "expired" } },
          },
        ]),
      };
    },
  });
  const failed = await read();
  assert.equal(failed.status, "unknown");
  assert.equal(failed.reports.length, 0);
  assert.ok(!failed.detail?.includes("sensitive"));
  now += 59_000;
  await read();
  assert.equal(calls, 1);
  now += 1_000;
  const recovered = await read();
  assert.equal(calls, 2);
  assert.equal(recovered.status, "unknown");
  assert.equal(recovered.reports.length, 2);
  assert.equal(recovered.reports[1].status, "unavailable");
});

test("fresh report cache expires after five minutes and malformed output is unknown", async () => {
  let now = NOW_MS,
    calls = 0;
  const read = createAccountQuotas({
    paseoHome: "/tmp/host",
    nowMs: () => now,
    execFile: async () => ({
      stdout: ++calls === 1 ? JSON.stringify([entry()]) : "not JSON",
    }),
  });
  assert.equal((await read()).status, "ok");
  now += 299_999;
  await read();
  assert.equal(calls, 1);
  now++;
  const result = await read();
  assert.equal(calls, 2);
  assert.equal(result.status, "unknown");
  assert.deepEqual(result.reports, []);
});

test("quota display distinguishes zero, unknown, expired and remaining-only windows", () => {
  const w = entry().report.windows[0];
  const live = accountWindowView(w, NOW_MS);
  assert.equal(live.value, "0% used · 100% left");
  assert.match(live.reset ?? "", /^Resets in 1 h 00 min \(/);
  const days = accountWindowView(
    {
      ...w,
      resetsAt: new Date(NOW_MS + (2 * 24 + 4) * 3600_000).toISOString(),
    },
    NOW_MS,
  );
  assert.match(days.reset ?? "", /^Resets in 2 d 4 h \(/);
  assert.equal(
    accountWindowView({ ...w, usedPct: null, remainingPct: null }, NOW_MS).used,
    null,
  );
  assert.equal(
    accountWindowView({ ...w, usedPct: null, remainingPct: 4 }, NOW_MS).used,
    96,
  );
  const expired = accountWindowView(
    { ...w, usedPct: 100, resetsAt: new Date(NOW_MS - 1).toISOString() },
    NOW_MS,
  );
  assert.equal(expired.used, null);
  assert.equal(expired.reset, null);
  assert.match(expired.value, /pending refresh/);
  assert.equal(
    accountWindowView({ ...w, id: "five_hour", label: "Session" }, NOW_MS)
      .label,
    "5 hours",
  );
  assert.equal(
    accountWindowView(
      { ...w, id: "weekly_model_fable", label: "Weekly · Fable" },
      NOW_MS,
    ).label,
    "Weekly · Fable",
  );
  assert.equal(
    accountWindowView(
      { ...w, id: "weekly_model_fable", label: "Weekly · Fable" },
      NOW_MS,
      "es",
    ).label,
    "Semanal · Fable",
  );
  assert.equal(
    accountWindowView({ ...w, id: "weekly", label: "Gemini · Semanal" }, NOW_MS)
      .label,
    "Gemini · Semanal",
  );
  assert.equal(
    accountWindowView({ ...w, id: "five_hour", label: "Gemini · 5h" }, NOW_MS)
      .label,
    "Gemini · 5h",
  );
  const antigravityWeekly = accountWindowView(
    {
      ...w,
      id: "gemini-weekly",
      label: "Gemini · Weekly",
      usedPct: 26.12,
      remainingPct: 73.88,
    },
    NOW_MS,
  );
  assert.equal(antigravityWeekly.label, "Gemini · Weekly");
  assert.equal(antigravityWeekly.value, "26% used · 74% left");
  assert.equal(quotaHarness("antigravity"), "antigravity");
  assert.equal(quotaHarness("opencode-go"), "opencode");
  assert.equal(quotaHarness("abliteration-ai"), "opencode");
  assert.equal(quotaHarness("codex"), "codex");
  assert.equal(quotaHarness("copilot"), null);
});

test("account quotas forward balances, tolerate unknown units/tones, and invalidate on cacheKey change", async () => {
  let key = "true";
  let calls = 0;
  const read = createAccountQuotas({
    paseoHome: "/tmp/host",
    nowMs: () => NOW_MS,
    cacheKey: () => key,
    execFile: async () => {
      calls++;
      return {
        stdout: JSON.stringify([
          {
            ...entry("abliteration-ai:abc"),
            sourceId: "abliteration-ai",
            sourceLabel: "abliteration.ai",
            report: {
              status: "available",
              windows: [],
              balances: [
                {
                  id: "credits",
                  label: "Credits",
                  used: 2.69,
                  remaining: 17.31,
                  limit: 20,
                  unit: "usd",
                  tone: "ok",
                },
                {
                  id: "custom",
                  label: "Custom Units",
                  remaining: 5,
                  unit: "compute-units",
                  tone: "future-tone",
                },
              ],
            },
          },
        ]),
      };
    },
  });

  const first = await read();
  assert.equal(calls, 1);
  assert.equal(first.status, "ok");
  assert.equal(first.reports[0].balances?.length, 2);
  assert.equal(first.reports[0].balances?.[1].unit, "compute-units");
  assert.equal(first.reports[0].balances?.[1].tone, "default");

  await read();
  assert.equal(calls, 1);

  key = "false";
  await read();
  assert.equal(calls, 2);
});

test("accountBalanceView formats USD, credits, requests, tokens, and expired balances in EN and ES", () => {
  const usd = accountBalanceView(
    {
      id: "credits",
      label: "Credits",
      used: 2.69,
      remaining: 17.31,
      limit: 20,
      unit: "usd",
      tone: "ok",
    },
    NOW_MS,
    "en",
  );
  assert.equal(usd.label, "Credits");
  assert.equal(usd.value, "$2.69 / $20.00 used · $17.31 left");
  assert.equal(usd.tone, "ok");
  assert.ok(usd.usedPct !== null && Math.abs(usd.usedPct - 13.45) < 0.01);

  const usdEs = accountBalanceView(
    {
      id: "credits",
      label: "Credits",
      used: 2.69,
      remaining: 17.31,
      limit: 20,
      unit: "usd",
      tone: "ok",
    },
    NOW_MS,
    "es",
  );
  assert.equal(usdEs.label, "Créditos");
  assert.match(usdEs.value, /usado/);
  assert.match(usdEs.value, /libre/);

  assert.equal(
    accountBalanceView(
      { id: "cr", label: "Credits", remaining: 0, unit: "credits", tone: "danger" },
      NOW_MS,
      "en",
    ).value,
    "0 credits left",
  );
  assert.equal(
    accountBalanceView(
      { id: "req", label: "Requests", used: 1200, unit: "requests" },
      NOW_MS,
      "en",
    ).value,
    "1,200 requests used",
  );
  assert.equal(
    accountBalanceView(
      { id: "tok", label: "Tokens", remaining: 2_500_000, unit: "tokens" },
      NOW_MS,
      "en",
    ).value,
    "2.5M tokens left",
  );
  const expired = accountBalanceView(
    {
      id: "credits",
      label: "Credits",
      used: 10,
      limit: 20,
      unit: "usd",
      resetsAt: new Date(NOW_MS - 1).toISOString(),
    },
    NOW_MS,
    "en",
  );
  assert.equal(expired.usedPct, null);
  assert.match(expired.value, /pending refresh/);
});

test("manual-refresh and not_fetched reports parse cleanly without failing account quotas", async () => {
  const read = createAccountQuotas({
    paseoHome: "/tmp/host",
    nowMs: () => NOW_MS,
    execFile: async () => ({
      stdout: JSON.stringify([
        {
          ...entry("antigravity:a"),
          sourceId: "antigravity",
          sourceLabel: "Antigravity",
          refresh: "manual",
          report: { status: "not_fetched" },
        },
      ]),
    }),
  });
  const result = await read();
  assert.equal(result.status, "ok");
  assert.equal(result.detail, null);
  assert.equal(result.reports.length, 1);
  assert.equal(result.reports[0].refresh, "manual");
  assert.equal(result.reports[0].status, "not_fetched");
  assert.deepEqual(result.reports[0].windows, []);
});

test("account quotas forward custom CLI prefixArgs and --home", async () => {
  const seen: { file: string; args: string[] }[] = [];
  const read = createAccountQuotas({
    paseoHome: "/custom/paseo-home",
    cli: { file: "/usr/bin/node", prefixArgs: ["/opt/paseo.js"] },
    nowMs: () => NOW_MS,
    execFile: async (file, args) => {
      seen.push({ file, args });
      return { stdout: JSON.stringify([entry()]) };
    },
  });
  await read();
  assert.deepEqual(seen, [
    {
      file: "/usr/bin/node",
      args: ["/opt/paseo.js", "usage", "--json", "--home", "/custom/paseo-home"],
    },
  ]);
});
