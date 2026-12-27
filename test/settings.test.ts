import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { z } from "zod";
import { createActions } from "../server/act";
import { createOverview } from "../server/overview";
import { ActInput, PrepareInput } from "../shared/cockpit";
import {
  CockpitSettingsSchema,
  CustomShortcutSchema,
  DEFAULT_COCKPIT_SETTINGS,
  cockpitSettings,
} from "../shared/settings";
import { NOW_MS, NOW_S, paseoWith, entry, tempDir } from "./helpers";
import type { PaseoApi } from "@getpaseo/client";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

test("cockpitSettings schema parses {} into safe JSON-compatible defaults", () => {
  const parsed = CockpitSettingsSchema.parse({});
  assert.deepEqual(parsed, DEFAULT_COCKPIT_SETTINGS);
  assert.equal(parsed.language, "auto");
  assert.equal(parsed.continuePrompt, "");
  assert.deepEqual(parsed.customShortcuts, []);
  assert.equal(parsed.aiBriefsEnabled, false);
  assert.equal(parsed.readClaudeTranscripts, false);
  assert.equal(parsed.queryGitHubPr, true);
  assert.equal(parsed.usageSnapshotEnabled, false);
  assert.equal(parsed.abliterationUsageEnabled, true);
  assert.equal(z.json().safeParse(parsed).success, true);
  assert.equal(cockpitSettings.scope, "host");
  assert.equal(cockpitSettings.version, 1);
});

test("custom shortcuts enforce regex, non-empty prompt, max 10 entries, and unique IDs", () => {
  assert.equal(
    CustomShortcutSchema.safeParse({ id: "wrap_up-1", label: "Wrap", prompt: "/handoff" })
      .success,
    true,
  );
  assert.equal(
    CustomShortcutSchema.safeParse({ id: "Bad ID", label: "Bad", prompt: "x" }).success,
    false,
  );
  assert.equal(
    CustomShortcutSchema.safeParse({ id: "ok", label: "Ok", prompt: "   " }).success,
    false,
  );
  assert.equal(
    CustomShortcutSchema.safeParse({ id: "ok", label: "Ok", prompt: "x".repeat(1001) })
      .success,
    false,
  );
  const eleven = Array.from({ length: 11 }, (_, i) => ({
    id: `s${i}`,
    label: `S${i}`,
    prompt: `p${i}`,
  }));
  assert.equal(
    CockpitSettingsSchema.safeParse({ customShortcuts: eleven }).success,
    false,
  );
  assert.equal(
    CockpitSettingsSchema.safeParse({
      customShortcuts: [
        { id: "dup", label: "One", prompt: "a" },
        { id: "dup", label: "Two", prompt: "b" },
      ],
    }).success,
    false,
  );
});

test("PrepareInput and ActInput require shortcutId iff action === shortcut", () => {
  const target = [{ source: "paseo" as const, ref: "a" }];
  assert.equal(PrepareInput.safeParse({ action: "shortcut", targets: target }).success, false);
  assert.equal(
    PrepareInput.safeParse({ action: "shortcut", shortcutId: "wrap", targets: target }).success,
    true,
  );
  assert.equal(
    PrepareInput.safeParse({ action: "continue", shortcutId: "wrap", targets: target }).success,
    false,
  );
  const baseAct = {
    reviewId: "r1",
    operationId: "o1",
    targets: [{ source: "paseo" as const, ref: "a", seen: "s" }],
    acknowledgeInterruption: false,
    confirmArchive: false,
    confirmedRisks: [],
  };
  assert.equal(ActInput.safeParse({ ...baseAct, action: "shortcut" }).success, false);
  assert.equal(
    ActInput.safeParse({ ...baseAct, action: "shortcut", shortcutId: "wrap", text: "x" }).success,
    false,
  );
  assert.equal(
    ActInput.safeParse({ ...baseAct, action: "message", text: "hi", shortcutId: "wrap" }).success,
    false,
  );
});

test("unknown shortcutId is rejected with a localized ActionFailure", async () => {
  const api = {
    agents: {
      ref: () => ({
        refresh: async () => ({
          agent: {
            id: "a",
            title: "A",
            status: "idle",
            archivedAt: null,
            activeTurn: null,
            pendingPermissions: [],
            labels: {},
          },
        }),
        send: async () => {
          throw new Error("must not send");
        },
      }),
      list: async () => ({ entries: [], pageInfo: { hasMore: false } }),
    },
  } as unknown as Pick<PaseoApi, "agents" | "workspaces">;

  const actions = createActions(api, {
    getSettings: () => DEFAULT_COCKPIT_SETTINGS,
  });
  await assert.rejects(
    actions.prepare({
      action: "shortcut",
      shortcutId: "missing",
      targets: [{ source: "paseo", ref: "a" }],
      locale: "en",
    }),
    /no longer exists/,
  );
  await assert.rejects(
    actions.prepare({
      action: "shortcut",
      shortcutId: "missing",
      targets: [{ source: "paseo", ref: "a" }],
      locale: "es",
    }),
    /ya no existe/,
  );
});

test("usageSnapshotEnabled remains disabled when COCKPIT_USAGE_SCRIPT is unset, and activates when configured", async () => {
  const dir = tempDir(cleanups);
  const state = join(dir, "state", "paseo-cockpit");
  mkdirSync(state, { recursive: true });
  const win = { input: 1, output: 1, cache_read: 1, cache_write: 1, messages: 1 };
  const ok = { status: "ok", detail: "", data_until: NOW_S - 60, windows: { "1d": win, "7d": win, "30d": win } };
  writeFileSync(
    join(state, "usage.json"),
    JSON.stringify({
      version: 1,
      generated_at: NOW_S - 60,
      harnesses: { claude: ok, codex: ok, opencode: ok, antigravity: ok },
    }),
  );

  const unsetOverview = await createOverview({
    paseo: paseoWith([entry("a")]),
    env: { XDG_STATE_HOME: join(dir, "state") },
    home: dir,
    nowMs: () => NOW_MS,
    accountQuotas: async () => ({ status: "ok", detail: null, reports: [] }),
    getSettings: () => ({ ...DEFAULT_COCKPIT_SETTINGS, usageSnapshotEnabled: true }),
  })();
  assert.equal(unsetOverview.usageScriptConfigured, false);
  assert.deepEqual(unsetOverview.sources.quota, { status: "disabled" });
  assert.equal(existsSync(join(state, "usage.lock")), false);

  let enabled = false;
  const run = createOverview({
    paseo: paseoWith([entry("a")]),
    env: {
      XDG_STATE_HOME: join(dir, "state"),
      COCKPIT_USAGE_SCRIPT: "/opt/example/snapshot.py",
    },
    home: dir,
    nowMs: () => NOW_MS,
    accountQuotas: async () => ({ status: "ok", detail: null, reports: [] }),
    getSettings: () => ({ ...DEFAULT_COCKPIT_SETTINGS, usageSnapshotEnabled: enabled }),
  });

  const off = await run();
  assert.equal(off.usageScriptConfigured, true);
  assert.deepEqual(off.sources.quota, { status: "disabled" });

  enabled = true;
  const on = await run();
  assert.equal(on.usageScriptConfigured, true);
  assert.equal(on.sources.quota.status, "ok");
  assert.equal(on.quota?.length, 4);
});
