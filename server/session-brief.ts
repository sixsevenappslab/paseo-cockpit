import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { realExecFile, type ExecFileFn } from "./exec";

export type BriefLanguage = "en" | "es";

export const BRIEF_MODEL = "opencode/big-pickle";
export const FALLBACK_BRIEF_MODEL = "haiku";
const PROMPTS: Record<BriefLanguage, string> = {
  en:
    "Summarize for the user the state of a coding agent session from its latest message. " +
    "Write 2 or 3 plain-text lines in English, with no markdown or bullets, at most 300 characters. " +
    "First the current state in one sentence; then the next step or concrete decision the user needs to make. " +
    "If nothing is needed from the user, say so. Do not invent anything not present in the message.",
  es:
    "Resumes para el usuario el estado de una sesión de un agente de código a partir de su último mensaje. " +
    "Escribe 2 o 3 líneas en español, en texto plano, sin markdown ni viñetas, como máximo 300 caracteres. " +
    "Primero el estado en una frase; después el siguiente paso o la decisión concreta que el usuario tiene que tomar. " +
    "Si no necesita nada del usuario, dilo. No inventes nada que no esté en el mensaje.",
};
const INPUT_CHARS = 8000;
const MAX_CHARS = 360;
const PARALLEL = 2;
const RETRY_MS = 10 * 60_000;

/** Extracts the actionable tail (stderr/stdout) instead of Node's `Command failed: <argv>` prefix. */
export function formatBriefError(err: unknown): string {
  const e = err as {
    message?: unknown;
    stderr?: unknown;
    stdout?: unknown;
    killed?: unknown;
  };
  const stderr = typeof e?.stderr === "string" ? e.stderr.trim() : "";
  const stdout = typeof e?.stdout === "string" ? e.stdout.trim() : "";
  const rawMsg =
    typeof e?.message === "string" ? e.message : String(err ?? "unknown error");
  const stripped = rawMsg.replace(/^Command failed:[^\n]*\n?/, "").trim();
  const detail = (stderr || stripped || stdout || rawMsg)
    .replace(/\s+/g, " ")
    .trim();
  const tail = detail.length > 160 ? `…${detail.slice(-159)}` : detail;
  return e?.killed && !/timed?\s*out/i.test(tail) ? `timeout: ${tail}` : tail;
}

/** Head and tail of a long message: the outcome is usually on top, the next step at the bottom. */
export function briefInput(text: string): string {
  if (text.length <= INPUT_CHARS) return text;
  const half = INPUT_CHARS / 2;
  return `${text.slice(0, half)}\n[…]\n${text.slice(-half)}`;
}

function extractText(stdout: string): string {
  const parts: string[] = [];
  let sawJsonEvent = false;
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const event = JSON.parse(trimmed) as {
        type?: unknown;
        part?: { text?: unknown };
      };
      if (typeof event?.type === "string") sawJsonEvent = true;
      if (event.type === "text" && typeof event.part?.text === "string") {
        parts.push(event.part.text);
      }
    } catch {
      /* Plain text or partial line: fall back if no JSON events matched. */
    }
  }
  return parts.length > 0 ? parts.join("") : sawJsonEvent ? "" : stdout;
}

export function cleanBrief(stdout: string): string | null {
  const text = extractText(stdout)
    .replace(/[*_`#]/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
  if (!text) return null;
  return text.length > MAX_CHARS
    ? text.slice(0, MAX_CHARS - 1).trimEnd() + "…"
    : text;
}

/**
 * Next-step briefs of finished turns, written by OpenCode's free model (`opencode/big-pickle`,
 * no tools, isolated XDG data dir so `~/.local/share/opencode/opencode.db` is untouched).
 * The overview never waits: a brief is generated in the background and shows on a later poll.
 */
export function createSessionBrief(options: {
  dir: string;
  execFile?: ExecFileFn;
  nowMs?: () => number;
  log?: (line: string) => void;
  enabled?: boolean | (() => boolean);
  language?: BriefLanguage | (() => BriefLanguage);
}) {
  const run = options.execFile ?? realExecFile;
  const now = options.nowMs ?? Date.now;
  const log = options.log ?? (() => {});
  const isEnabled = () =>
    typeof options.enabled === "function"
      ? options.enabled()
      : (options.enabled ?? false);
  const currentLang = (): BriefLanguage =>
    typeof options.language === "function"
      ? options.language()
      : (options.language ?? "en");
  const file = join(options.dir, "briefs.json");
  let briefs: Record<string, { hash: string; brief: string; at: number }> = {};
  let loaded: Promise<void> | null = null;
  const failed = new Map<string, number>();
  const queue: { id: string; hash: string; text: string; prompt: string }[] =
    [];
  const queued = new Set<string>();
  const busySlots = new Set<number>();
  let opencodeCooldownUntil = 0;
  let claudeCooldownUntil = 0;

  const load = () =>
    (loaded ??= readFile(file, "utf8")
      .then((raw) => {
        const stored: unknown = JSON.parse(raw);
        if (!stored || typeof stored !== "object" || Array.isArray(stored))
          return;
        for (const [id, entry] of Object.entries(stored)) {
          const e = entry as { hash?: unknown; brief?: unknown; at?: unknown };
          if (
            typeof e?.hash === "string" &&
            typeof e.brief === "string" &&
            typeof e.at === "number" &&
            !briefs[id]
          )
            briefs[id] = { hash: e.hash, brief: e.brief, at: e.at };
        }
      })
      .catch(() => {}));
  let saving: Promise<void> = Promise.resolve();

  /** Writes one at a time: the two parallel jobs would race on the same temp file. */
  function save() {
    // One failed write must not poison the chain for every later brief.
    saving = saving
      .catch(() => {})
      .then(async () => {
        briefs = Object.fromEntries(
          Object.entries(briefs)
            .sort(([, a], [, b]) => b.at - a.at)
            .slice(0, 300),
        );
        await mkdir(options.dir, { recursive: true });
        const tmp = `${file}.tmp`;
        await writeFile(tmp, JSON.stringify(briefs));
        await rename(tmp, file);
      });
    return saving;
  }

  async function generate(
    job: { id: string; hash: string; text: string; prompt: string },
    slot: number,
  ) {
    if (!isEnabled()) return;
    const emptyDir = join(options.dir, "brief-cwd");
    const dataDir = join(options.dir, `brief-opencode-${slot}`);
    const input = briefInput(job.text);
    let lastErr: unknown = null;

    if (now() >= opencodeCooldownUntil) {
      try {
        await Promise.all([
          mkdir(emptyDir, { recursive: true }),
          mkdir(dataDir, { recursive: true }),
        ]);
        const { stdout } = await run(
          "opencode",
          [
            "run",
            "--pure",
            "--dir",
            emptyDir,
            "--title",
            "brief",
            "--format",
            "json",
            "-m",
            BRIEF_MODEL,
            job.prompt,
          ],
          {
            timeout: 15_000,
            maxBuffer: 65536,
            cwd: emptyDir,
            input,
            env: {
              ...process.env,
              XDG_DATA_HOME: dataDir,
              XDG_STATE_HOME: dataDir,
              OPENCODE_CONFIG_CONTENT: '{"tools":{"*":false}}',
            },
          },
        );
        const brief = cleanBrief(stdout);
        if (!brief) throw new Error("opencode returned empty brief");
        briefs[job.id] = { hash: job.hash, brief, at: now() };
        await save().catch(() => log("cockpit: briefs.json not writable"));
        return;
      } catch (err) {
        opencodeCooldownUntil = now() + RETRY_MS;
        lastErr = err;
      }
    }

    if (now() >= claudeCooldownUntil) {
      try {
        await mkdir(emptyDir, { recursive: true });
        const { stdout } = await run(
          "claude",
          [
            "-p",
            "--setting-sources",
            "",
            "--model",
            FALLBACK_BRIEF_MODEL,
            "--no-session-persistence",
            "--strict-mcp-config",
            "--tools",
            "",
            "--system-prompt",
            job.prompt,
          ],
          {
            timeout: 30_000,
            maxBuffer: 65536,
            cwd: emptyDir,
            input,
          },
        );
        const brief = cleanBrief(stdout);
        if (!brief) throw new Error("claude returned empty brief");
        briefs[job.id] = { hash: job.hash, brief, at: now() };
        await save().catch(() => log("cockpit: briefs.json not writable"));
        return;
      } catch (err) {
        claudeCooldownUntil = now() + RETRY_MS;
        lastErr = err;
      }
    }

    if (lastErr === null) return;
    failed.set(`${job.id}:${job.hash}`, now() + RETRY_MS);
    log(`cockpit: brief failed (${formatBriefError(lastErr)})`);
  }

  function pump() {
    while (busySlots.size < PARALLEL && queue.length) {
      let slot = 0;
      while (busySlots.has(slot)) slot++;
      busySlots.add(slot);
      const job = queue.shift()!;
      void generate(job, slot).finally(() => {
        busySlots.delete(slot);
        queued.delete(job.id);
        pump();
      });
    }
  }

  return (agentId: string, text: string, settled: boolean): string | null => {
    if (!isEnabled()) return null;
    void load();
    const lang = currentLang();
    const hash = createHash("sha256")
      .update(`${lang}\0${text}`)
      .digest("hex")
      .slice(0, 16);
    const hit = briefs[agentId];
    if (hit?.hash === hash) return hit.brief;
    // Mid-turn text is a moving target; a stale brief would describe an older turn.
    if (!settled || queued.has(agentId)) return null;
    if (now() < opencodeCooldownUntil && now() < claudeCooldownUntil)
      return null;
    if ((failed.get(`${agentId}:${hash}`) ?? 0) > now()) return null;
    const prompt = PROMPTS[lang];
    queued.add(agentId);
    void load().then(() => {
      if (!isEnabled() || briefs[agentId]?.hash === hash) {
        queued.delete(agentId);
        return;
      }
      queue.push({ id: agentId, hash, text, prompt });
      pump();
    });
    return null;
  };
}
