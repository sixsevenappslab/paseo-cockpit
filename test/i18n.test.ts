import assert from "node:assert/strict";
import { test } from "node:test";
import {
  accountBalanceView,
  accountWindowView,
  actionDisabled,
  ageLabel,
  contextView,
  durationLabel,
  gitView,
  groupRows,
  harnessActivityView,
  harnessSizeLine,
  loginLabel,
  quotaView,
  resumeLine,
  sessionSettingsLabel,
  sidebarSessionCounts,
  sourceNote,
  subagentsLabel,
  timeLabel,
} from "../client/model";
import { activeFilterChips, DEFAULT_FILTERS } from "../client/filters";
import { checkLogins } from "../server/logins";
import { measureHarness } from "../server/harness-size";
import { detectReplyHint } from "../server/session-digest";
import { paseoFailureReason } from "../server/sessions";
import { readUsage } from "../server/usage";
import {
  MESSAGES,
  defaultContinuePrompt,
  resolveLanguage,
  t,
  type MessageKey,
} from "../shared/i18n";
import { NOW_MS, tempDir } from "./helpers";
import type { RowT } from "../shared/cockpit";

const SPANISH_LEAK =
  /\b(?:sesi[oó]n|sesiones|cuota|revisi[oó]n|reanudaci[oó]n|necesita|bloqueada|ejecución|terminado|razonamiento|modo:|subagente|sin motivo|desconocido|caducado|ausente|fichero|carpeta|atrás|hace|parada|trabaja|abierta|borrador|mergeada|cerrada|permiso|ajustes|atajo|guardar|restablecer|enviar|cancelar|archivar|respuesta|continuar|continúa|opciones|pregunta|pide datos|fijados|no instalado|sin datos|sin snapshot|obsoleto|ilegible|no disponible|actualizando|cargando|herramienta|reintentar)\b/i;

const placeholders = (text: string) =>
  [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();

test("resolveLanguage respects explicit overrides, Spanish locales, and English fallback", () => {
  assert.equal(resolveLanguage("es", "en-US"), "es");
  assert.equal(resolveLanguage("en", "es-ES"), "en");
  assert.equal(resolveLanguage("auto", "es"), "es");
  assert.equal(resolveLanguage("auto", "es-MX"), "es");
  assert.equal(resolveLanguage("auto", "es_AR"), "es");
  assert.equal(resolveLanguage("auto", "en-GB"), "en");
  assert.equal(resolveLanguage("auto", "fr-FR"), "en");
  assert.equal(resolveLanguage("auto", undefined), "en");
  assert.equal(defaultContinuePrompt("en"), "continue");
  assert.equal(defaultContinuePrompt("es"), "continúa");
});

test("EN and ES message catalogs have identical keys and placeholder names", () => {
  const enKeys = Object.keys(MESSAGES.en).sort() as MessageKey[];
  const esKeys = Object.keys(MESSAGES.es).sort() as MessageKey[];
  assert.deepEqual(enKeys, esKeys);
  for (const key of enKeys) {
    assert.deepEqual(
      placeholders(MESSAGES.en[key]),
      placeholders(MESSAGES.es[key]),
      `placeholder mismatch on ${key}`,
    );
  }
});

test("English catalog and English runtime outputs contain zero Spanish text leakage", () => {
  for (const [key, value] of Object.entries(MESSAGES.en)) {
    // Allow explicit language selector option label "Español".
    if (key === "settings.languageEs") continue;
    assert.doesNotMatch(value, SPANISH_LEAK, `Spanish leak in EN[${key}]: ${value}`);
  }

  const sampleRow: RowT = {
    source: "paseo",
    ref: "a1",
    name: "Sample",
    harness: "claude",
    model: "claude-opus-4-7",
    context: { usedTokens: 50_000, maxTokens: 200_000 },
    thinking: "high",
    mode: "auto",
    githubRepo: "acme/web",
    branch: "feat/demo",
    pr: { number: 42, state: "merged" },
    project: "web",
    workspace: "main",
    state: "waiting",
    detail: t("en", "sessions.pendingPermission"),
    runningSince: null,
    lastActivity: 1000,
    subagents: 2,
    activeSubagents: 1,
    parentRef: null,
    idleDays: null,
  };

  const cleanups: (() => void)[] = [];
  const emptyDir = tempDir(cleanups);
  try {
    const outputs = [
      ...groupRows([sampleRow], "en").map((s) => s.title),
      sidebarSessionCounts([sampleRow], "en").accessibilityLabel,
      ageLabel(3600, "en"),
      durationLabel(7200, "en"),
      timeLabel(sampleRow, 4600, "en"),
      gitView(sampleRow, "en").pr?.accessibilityLabel ?? "",
      contextView(sampleRow, "en").label,
      sessionSettingsLabel(sampleRow, "en") ?? "",
      subagentsLabel(sampleRow, "en") ?? "",
      sourceNote({ status: "unknown", detail: t("en", "usage.stale"), ageSeconds: 14_400 }, "en") ?? "",
      quotaView({ harness: "claude", status: "ok", dataUntil: 1000, windows: null }, 60, "en").note ?? "",
      loginLabel("caducado", "en"),
      harnessSizeLine(
        {
          harness: "opencode",
          status: "absent",
          detail: t("en", "harness.notInstalled"),
          instructionsFile: "AGENTS.md",
          instructionsBytes: null,
          skills: null,
          hooks: 0,
          hooksSupported: false,
        },
        "en",
      ),
      actionDisabled(sampleRow, "continue", "en") ?? "",
      resumeLine(
        {
          jobId: "j1",
          ref: "a1",
          name: "Sample",
          status: "waiting",
          reason: t("en", "resume.reasonWaiting"),
          nextCheck: NOW_MS + 3600_000,
          blocking: [{ id: "five_hour", resetsAt: NOW_MS + 3600_000 }],
          createdAt: NOW_MS,
          updatedAt: NOW_MS,
        },
        NOW_MS,
        "en",
      ),
      accountWindowView(
        { id: "weekly", label: "Weekly", usedPct: 20, remainingPct: 80, resetsAt: new Date(NOW_MS + 3600_000).toISOString() },
        NOW_MS,
        "en",
      ).value,
      accountBalanceView(
        { id: "credits", label: "Credits", used: 2.5, remaining: 17.5, limit: 20, unit: "usd", tone: "ok" },
        NOW_MS,
        "en",
      ).value,
      harnessActivityView([sampleRow], "claude", 1500, "ok", "en").sessionsLine,
      ...checkLogins({ home: emptyDir, nowMs: NOW_MS, lang: "en" }).map((l) => l.detail),
      ...measureHarness({ home: emptyDir, env: {}, lang: "en" }).map((h) => h.detail ?? ""),
      paseoFailureReason(new Error("ECONNREFUSED"), "en"),
      readUsage({ dir: emptyDir, nowMs: NOW_MS, lang: "en" }).source.detail ?? "",
      detectReplyHint("Done. Should I proceed?", null, "en")?.label ?? "",
      ...activeFilterChips(
        {
          ...DEFAULT_FILTERS,
          query: "oauth",
          harnesses: ["claude"],
          states: ["reply", "blocked"],
          projects: ["acme-web"],
          roles: ["root", "subagent", "with_subagents", "with_pr"],
          range: "24h",
        },
        "en",
      ).map((chip) => chip.label),
    ];
    for (const out of outputs) {
      assert.doesNotMatch(out, SPANISH_LEAK, `Spanish leak in EN output: ${out}`);
    }
  } finally {
    while (cleanups.length) cleanups.pop()!();
  }
});
