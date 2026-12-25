import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BRIEF_MODEL,
  FALLBACK_BRIEF_MODEL,
  briefInput,
  cleanBrief,
  createSessionBrief,
  formatBriefError,
} from "../server/session-brief";
import type { ExecFileFn } from "../server/exec";

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("cleanBrief parses opencode JSONL events, strips markdown and clips; briefInput keeps head and tail", () => {
  assert.equal(
    cleanBrief("**Estado:** hecho.\n- **Siguiente:** mirar el móvil.\n"),
    "Estado: hecho.\nSiguiente: mirar el móvil.",
  );
  assert.equal(
    cleanBrief(
      [
        JSON.stringify({ type: "step_start" }),
        JSON.stringify({
          type: "text",
          part: { type: "text", text: "**Estado:** hecho.\n" },
        }),
        JSON.stringify({
          type: "text",
          part: { type: "text", text: "- Siguiente: revisar PR." },
        }),
        JSON.stringify({ type: "step_finish" }),
      ].join("\n"),
    ),
    "Estado: hecho.\nSiguiente: revisar PR.",
  );
  assert.equal(cleanBrief(JSON.stringify({ type: "step_start" })), null);
  assert.equal(cleanBrief("  \n"), null);
  assert.equal(cleanBrief("x".repeat(500))!.length, 360);
  const long = "A".repeat(5000) + "B".repeat(5000);
  const input = briefInput(long);
  assert.ok(input.startsWith("A") && input.endsWith("B"));
  assert.ok(input.length < long.length);
});

test("briefs are disabled by default with zero spawns and no briefs.json write", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cockpit-brief-"));
  let calls = 0;
  const brief = createSessionBrief({
    dir,
    execFile: async () => {
      calls++;
      return { stdout: "should not run" };
    },
  });
  assert.equal(brief("a", "final text", true), null);
  await settle();
  assert.equal(calls, 0);
  assert.equal(existsSync(join(dir, "briefs.json")), false);
});

test("briefs are generated once per finished message, in the background, and survive a reload", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cockpit-brief-"));
  const calls: {
    file: string;
    args: string[];
    input?: string;
    env?: NodeJS.ProcessEnv;
  }[] = [];
  const execFile: ExecFileFn = async (file, args, options) => {
    calls.push({ file, args, input: options.input, env: options.env });
    return {
      stdout: JSON.stringify({
        type: "text",
        part: { type: "text", text: "Hecho.\nFalta que el usuario decida X." },
      }),
    };
  };
  const brief = createSessionBrief({
    dir,
    execFile,
    enabled: true,
    language: "es",
  });
  assert.equal(brief("a", "mid-turn text", false), null);
  await settle();
  assert.equal(calls.length, 0, "never summarises a running turn");

  assert.equal(brief("a", "final text", true), null);
  assert.equal(brief("a", "final text", true), null, "no duplicate job");
  assert.equal(brief("b", "second text", true), null);
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].file, "opencode");
  assert.ok(calls[0].args.includes("--pure"));
  assert.ok(calls[0].args.includes("--title"));
  assert.ok(calls[0].args.includes(BRIEF_MODEL));
  assert.equal(calls[0].env?.OPENCODE_CONFIG_CONTENT, '{"tools":{"*":false}}');
  assert.deepEqual(
    calls.map((c) => c.env?.XDG_DATA_HOME).sort(),
    [join(dir, "brief-opencode-0"), join(dir, "brief-opencode-1")],
    "parallel workers use isolated per-slot data dirs so opencode.db never collides",
  );
  assert.deepEqual(calls.map((c) => c.env?.XDG_STATE_HOME).sort(), [
    join(dir, "brief-opencode-0"),
    join(dir, "brief-opencode-1"),
  ]);
  assert.deepEqual(
    calls.map((c) => c.input).sort(),
    ["final text", "second text"],
    "messages go by stdin, not argv",
  );
  assert.equal(
    brief("a", "final text", true),
    "Hecho.\nFalta que el usuario decida X.",
  );
  assert.equal(
    brief("a", "a newer message", false),
    null,
    "stale brief is hidden",
  );

  const reloaded = createSessionBrief({
    dir,
    enabled: true,
    language: "es",
    execFile: async () => {
      throw new Error("must not run");
    },
  });
  reloaded("a", "final text", true);
  await settle();
  assert.equal(
    reloaded("a", "final text", true),
    "Hecho.\nFalta que el usuario decida X.",
  );
});

test("brief language selects English or Spanish prompt and isolates cache keys by language", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cockpit-brief-"));
  const prompts: string[] = [];
  let lang: "en" | "es" = "en";
  const brief = createSessionBrief({
    dir,
    enabled: true,
    language: () => lang,
    execFile: async (_file, args) => {
      prompts.push(args[args.length - 1]);
      return { stdout: lang === "en" ? "Done. Nothing needed." : "Hecho. Nada pendiente." };
    },
  });
  assert.equal(brief("a", "same text", true), null);
  await settle();
  assert.equal(brief("a", "same text", true), "Done. Nothing needed.");
  assert.match(prompts[0], /in English/);

  lang = "es";
  assert.equal(brief("a", "same text", true), null);
  await settle();
  assert.equal(brief("a", "same text", true), "Hecho. Nada pendiente.");
  assert.match(prompts[1], /en español/);
});

test("falls back to claude haiku when opencode hits its free limit, and backs off when both fail", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cockpit-brief-"));
  const calls: string[] = [];
  let clock = 0;
  let claudeFails = false;
  const lines: string[] = [];
  const brief = createSessionBrief({
    dir,
    enabled: true,
    language: "es",
    nowMs: () => clock,
    log: (line) => lines.push(line),
    execFile: async (file, args) => {
      calls.push(file);
      if (file === "opencode") {
        const err = new Error(
          `Command failed: opencode ${args.join(" ")}\nAI_APICallError: Free usage limit reached.`,
        );
        throw err;
      }
      if (claudeFails) {
        const err = Object.assign(
          new Error(`Command failed: claude ${args.join(" ")}`),
          { stderr: "Error: You've hit your session limit · resets 11pm" },
        );
        throw err;
      }
      assert.ok(args.includes(FALLBACK_BRIEF_MODEL));
      return { stdout: "Resumen vía Haiku.\nSin pendientes para el usuario." };
    },
  });

  brief("a", "first text", true);
  await settle();
  assert.deepEqual(calls, ["opencode", "claude"]);
  assert.equal(
    brief("a", "first text", true),
    "Resumen vía Haiku.\nSin pendientes para el usuario.",
  );

  // While opencode is in cooldown, a second brief goes straight to claude without waiting on opencode.
  brief("b", "second text", true);
  await settle();
  assert.deepEqual(calls, ["opencode", "claude", "claude"]);

  // If claude also fails, it logs the stderr cause (not the argv prefix) and backs off for 10 min.
  claudeFails = true;
  brief("c", "third text", true);
  await settle();
  brief("c", "third text", true);
  await settle();
  assert.deepEqual(calls, ["opencode", "claude", "claude", "claude"]);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /You've hit your session limit/);
  assert.doesNotMatch(lines[0], /Command failed:/);

  // After cooldown, both providers are eligible again.
  clock += 11 * 60_000;
  brief("c", "third text", true);
  await settle();
  assert.deepEqual(calls, [
    "opencode",
    "claude",
    "claude",
    "claude",
    "opencode",
    "claude",
  ]);
});

test("formatBriefError preserves the end of stderr and flags timeouts", () => {
  const err = Object.assign(
    new Error("Command failed: opencode run --pure --dir /very/long/path"),
    {
      stderr: "prefix ".repeat(30) + "root cause: token expired",
      killed: true,
    },
  );
  const formatted = formatBriefError(err);
  assert.match(formatted, /^timeout: …/);
  assert.match(formatted, /root cause: token expired$/);
});
