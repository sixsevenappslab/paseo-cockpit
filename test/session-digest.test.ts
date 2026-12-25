import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createSessionDigest,
  detectReplyHint,
  digestText,
  githubRepository,
} from "../server/session-digest";
import type { PaseoReader } from "../server/sessions";

test("digest uses the latest visible assistant update, never prompts, reasoning or tool output", async () => {
  const read = createSessionDigest({
    agents: {
      list: async () => ({ entries: [] }),
      ref: () => ({
        timeline: {
          refetch: async () => ({
            entries: [
              { item: { type: "assistant_message", text: "An older update" } },
              {
                item: {
                  type: "assistant_message",
                  text: "**Fix deployed.**\n- [PR 1](https://github.com/o/r/pull/1) verified.\n```sh\nsecret command\n```",
                },
              },
              { item: { type: "user_message", text: "/start first prompt" } },
              {
                item: { type: "reasoning", text: "private internal reasoning" },
              },
              { item: { type: "tool_call", text: "tool output" } },
            ],
          }),
        },
      }),
    },
  } satisfies PaseoReader);
  assert.equal(await read({ id: "a" }), "Fix deployed. PR 1 verified.");
  assert.equal(digestText("You've hit your session limit"), null);
  assert.equal(digestText("```code only```"), null);
  assert.ok(digestText("x".repeat(1000))!.length <= 480);
});

test("digest caching refreshes changed sessions and isolates unavailable timelines", async () => {
  let calls = 0;
  const read = createSessionDigest({
    agents: {
      list: async () => ({ entries: [] }),
      ref: () => ({
        timeline: {
          refetch: async () => {
            calls++;
            if (calls === 3) throw Error("unavailable");
            return {
              entries: [
                {
                  item: { type: "assistant_message", text: `Update ${calls}` },
                },
              ],
            };
          },
        },
      }),
    },
  });
  assert.equal(await read({ id: "a", updatedAt: "1" }), "Update 1");
  assert.equal(await read({ id: "a", updatedAt: "1" }), "Update 1");
  assert.equal(
    await read({ id: "a", status: "closed", updatedAt: "1" }),
    "Update 1",
    "unloaded sessions reuse cached digest without refetching",
  );
  assert.equal(
    await read({ id: "unloaded", status: "closed", updatedAt: "1" }),
    null,
    "cold unloaded sessions do not wake the runtime via timeline.refetch",
  );
  assert.equal(calls, 1);
  assert.equal(await read({ id: "a", updatedAt: "2" }), "Update 2");
  assert.equal(await read({ id: "b" }), null);
});

test("GitHub cards use real SSH/HTTPS remotes and strip credentials without accepting other hosts", () => {
  for (const remote of [
    "git@github.com:owner/repo.git",
    "https://github.com/owner/repo.git",
    "ssh://git@github.com/owner/repo",
    "https://token@github.com/owner/repo.git?private=secret",
  ])
    assert.equal(githubRepository(remote), "owner/repo");
  for (const remote of [
    "https://github.com.evil/owner/repo",
    "https://gitlab.com/owner/repo",
    "https://github.com/owner/repo/extra",
    "../repo",
    null,
  ])
    assert.equal(githubRepository(remote), null);
});

test("slow timeline queues have a bounded reply, single-flight and cached failures", async () => {
  let calls = 0,
    zeroCalls = 0,
    now = 0;
  const read = createSessionDigest(
    {
      agents: {
        list: async () => ({ entries: [] }),
        ref: (id) => ({
          timeline: {
            refetch: async () => {
              calls++;
              if (id === "0") zeroCalls++;
              return new Promise(() => {});
            },
          },
        }),
      },
    },
    { nowMs: () => now, timeoutMs: 20, replyBudgetMs: 10 },
  );
  const started = Date.now();
  const result = await Promise.all(
    Array.from({ length: 80 }, (_, i) => read({ id: String(i) })),
  );
  assert.ok(
    Date.now() - started < 150,
    "overview must not wait for all queue batches",
  );
  assert.ok(result.every((v) => v === null));
  await Promise.all([read({ id: "0" }), read({ id: "0" })]);
  assert.equal(
    zeroCalls,
    1,
    "pending requests for the same session are shared",
  );
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(calls, 80);
  await read({ id: "0", updatedAt: "new-revision" });
  assert.equal(calls, 80, "failed reads back off even when updatedAt changes");
  now = 10_000;
  await read({ id: "0" });
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(calls, 81);
});

test("a ready brief replaces the digest; settled state comes from the agent status", async () => {
  const seen: [string, string, boolean][] = [];
  const read = createSessionDigest(
    {
      agents: {
        list: async () => ({ entries: [] }),
        ref: () => ({
          timeline: {
            refetch: async () => ({
              entries: [
                {
                  item: {
                    type: "assistant_message",
                    text: "**Long** final message",
                  },
                },
              ],
            }),
          },
        }),
      },
    } as PaseoReader,
    {
      brief: (id, text, settled) => {
        seen.push([id, text, settled]);
        return settled ? "Brief" : null;
      },
    },
  );
  assert.equal(await read({ id: "a", status: "idle", updatedAt: 1 }), "Brief");
  assert.equal(
    await read({ id: "b", status: "running", updatedAt: 1 }),
    "Long final message",
  );
  assert.deepEqual(seen, [
    ["a", "**Long** final message", true],
    ["b", "**Long** final message", false],
  ]);
});

test("detectReplyHint classifies options, ok, continue, question, and informal input requests in EN and ES", () => {
  // Spanish cues with Spanish output
  assert.deepEqual(
    detectReplyHint(
      "Tenemos dos caminos:\n1. Migrar ahora\n2. Dejarlo tras el release\n¿Cuál prefieres?",
      null,
      "es",
    ),
    {
      kind: "options",
      label: "Opciones (1/2)",
      options: ["1", "2"],
    },
  );
  assert.deepEqual(
    detectReplyHint(
      "Opciones disponibles:\nA) Usar cache en memoria\nB) Persistir en SQLite",
      null,
      "es",
    ),
    {
      kind: "options",
      label: "Opciones (A/B)",
      options: ["A", "B"],
    },
  );
  assert.deepEqual(
    detectReplyHint("Plan listo y tests en verde. ¿Lo aplico y abro la PR?", null, "es"),
    { kind: "ok", label: "Listo: OK" },
  );
  assert.deepEqual(
    detectReplyHint("Todo preparado para el despliegue. Dime ok cuando quieras que lo lance.", null, "es"),
    { kind: "ok", label: "Listo: OK" },
  );
  assert.deepEqual(
    detectReplyHint("Wave 1 completada con todos los tests pasando. ¿Seguimos con la Wave 2?", null, "es"),
    { kind: "continue", label: "Listo: Continúa" },
  );
  assert.deepEqual(
    detectReplyHint("Primera parte lista. Cuando quieras seguimos con el resto.", null, "es"),
    { kind: "continue", label: "Listo: Continúa" },
  );
  assert.deepEqual(
    detectReplyHint("He revisado los logs. ¿En qué entorno ocurrió el fallo?", null, "es"),
    { kind: "question", label: "Pregunta" },
  );
  assert.deepEqual(
    detectReplyHint(
      "Ya está configurado el cliente. Pásame el ID del dispositivo cuando lo tengas para terminar la prueba.",
      null,
      "es",
    ),
    { kind: "input", label: "Pide datos" },
  );
  assert.deepEqual(
    detectReplyHint(
      "Resumen completado.",
      "PR mergeada; falta que el usuario confirme el dominio final.",
      "es",
    ),
    { kind: "input", label: "Pide datos" },
  );

  // English cues with default English output
  assert.deepEqual(
    detectReplyHint("Two options:\n1. Migrate now\n2. Wait until v1.1\nWhich option do you prefer?"),
    { kind: "options", label: "Options (1/2)", options: ["1", "2"] },
  );
  assert.deepEqual(
    detectReplyHint("Options:\nA) Use in-memory cache\nB) Persist in SQLite"),
    { kind: "options", label: "Options (A/B)", options: ["A", "B"] },
  );
  assert.deepEqual(
    detectReplyHint("Plan ready and tests passing. Should I proceed and open the PR?"),
    { kind: "ok", label: "Ready: OK" },
  );
  assert.deepEqual(
    detectReplyHint("Wave 1 finished with green tests. Ready to continue to Wave 2."),
    { kind: "continue", label: "Ready: Continue" },
  );
  assert.deepEqual(
    detectReplyHint("Checked the logs. Which environment hit this failure?"),
    { kind: "question", label: "Question" },
  );
  assert.deepEqual(
    detectReplyHint("Client is set up. Please share the device ID when you have it."),
    { kind: "input", label: "Needs input" },
  );

  // Completed work or numbered summary without choice cues returns null
  assert.equal(
    detectReplyHint(
      "Cambios desplegados:\n1. Fix en servidor\n2. Tests actualizados\nTodo listo.",
    ),
    null,
  );
  assert.equal(
    detectReplyHint(
      "Everything deployed cleanly.",
      "Deployed to production. Nothing is needed from the user.",
    ),
    null,
  );
});
