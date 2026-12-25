import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  HARNESS_NAMES,
  type HarnessQuotaT,
  type SourceStatusT,
} from "../shared/cockpit";
import { t, type Language } from "../shared/i18n";
import { realExecFile, type ExecFileFn } from "./exec";

export const STALE_AFTER_S = 3 * 3600;
export const REFRESH_AFTER_S = 10 * 60;
export const REFRESH_TIMEOUT_MS = 120_000;
export const REFRESH_RETRY_MS = 10 * 60 * 1000;

const Win = z.object({
  input: z.number(),
  output: z.number(),
  cache_read: z.number(),
  cache_write: z.number(),
  messages: z.number(),
});
const Windows = z.object({ "1d": Win, "7d": Win, "30d": Win });
const Entry = z.object({
  status: z.enum(["ok", "unknown"]),
  detail: z.string().optional(),
  data_until: z.number().nullish(),
  windows: Windows.nullish(),
});
const SnapshotFile = z.object({
  version: z.number(),
  generated_at: z.number(),
  harnesses: z.record(z.string(), z.unknown()),
});

export interface UsageReading {
  quota: HarnessQuotaT[] | null;
  source: SourceStatusT;
  /** snapshot age in seconds; null when disabled or when there is no readable snapshot */
  ageSeconds: number | null;
}

export function disabledUsage(): UsageReading {
  return {
    quota: null,
    source: { status: "disabled" },
    ageSeconds: null,
  };
}

function allUnknown(detail: string): HarnessQuotaT[] {
  return HARNESS_NAMES.map((harness) => ({
    harness,
    status: "unknown",
    detail,
    dataUntil: null,
    windows: null,
  }));
}

export function readUsage(options: {
  dir: string;
  nowMs: number;
  lang?: Language;
}): UsageReading {
  const lang = options.lang ?? "en";
  const nowS = options.nowMs / 1000;
  const none = (detail: string): UsageReading => ({
    quota: allUnknown(detail),
    source: { status: "unknown", detail },
    ageSeconds: null,
  });
  let text: string;
  try {
    text = readFileSync(join(options.dir, "usage.json"), "utf8");
  } catch (err) {
    return none(
      (err as NodeJS.ErrnoException).code === "ENOENT"
        ? t(lang, "usage.noSnapshot")
        : t(lang, "usage.unreadable"),
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return none(t(lang, "usage.unreadable"));
  }
  const file = SnapshotFile.safeParse(json);
  if (!file.success) return none(t(lang, "usage.unreadable"));
  if (file.data.version !== 1) return none(t(lang, "usage.unsupportedVersion"));

  // A clock that runs ahead must not print a negative age.
  const age = Math.max(0, Math.floor(nowS - file.data.generated_at));
  const stale = age >= STALE_AFTER_S;
  const quota = HARNESS_NAMES.map((harness): HarnessQuotaT => {
    const parsed = Entry.safeParse(file.data.harnesses[harness]);
    if (!parsed.success)
      return {
        harness,
        status: "unknown",
        detail: t(lang, "usage.unreadableEntry"),
        dataUntil: null,
        windows: null,
      };
    const e = parsed.data;
    return {
      harness,
      status: stale ? "unknown" : e.status,
      detail: stale ? t(lang, "usage.stale") : e.detail,
      dataUntil: e.data_until ?? null,
      windows: e.windows ?? null,
    };
  });
  const source: SourceStatusT = stale
    ? {
        status: "unknown",
        detail: t(lang, "usage.stale"),
        ageSeconds: age,
      }
    : { status: "ok", ageSeconds: age };
  return { quota, source, ageSeconds: age };
}

export interface Refresher {
  /** Starts a background run when needed. Returns true if one was launched. Never waits for it. */
  maybeStart(reading: UsageReading): boolean;
  isRunning(): boolean;
  /** why the last run failed, or null */
  lastFailure(): string | null;
}

/**
 * Regenerates the snapshot on demand. The command, the script path and the argv are fixed
 * here: nothing from the client reaches execFile. Single flight in memory plus a lock file,
 * so a plugin reload during a run does not start a second one.
 */
export function createRefresher(options: {
  dir: string;
  script: string;
  python?: string;
  env?: NodeJS.ProcessEnv;
  execFile?: ExecFileFn;
  nowMs?: () => number;
  timeoutMs?: number;
  retryMs?: number;
  log?: (line: string) => void;
  getLanguage?: () => Language;
}): Refresher {
  const run = options.execFile ?? realExecFile;
  const now = options.nowMs ?? Date.now;
  const env = options.env ?? process.env;
  const interpreter =
    options.python?.trim() || env.COCKPIT_PYTHON?.trim() || "python3";
  const timeoutMs = options.timeoutMs ?? REFRESH_TIMEOUT_MS;
  const retryMs = options.retryMs ?? REFRESH_RETRY_MS;
  const log = options.log ?? (() => {});
  const lang = options.getLanguage ?? (() => "en" as Language);
  const lockPath = join(options.dir, "usage.lock");
  let running = false;
  let failedAt: number | null = null;
  let failureKey: "usage.lockFailed" | "usage.refreshTimeout" | "usage.refreshFailed" | null = null;

  function lockFailed(): boolean {
    failedAt = now();
    failureKey = "usage.lockFailed";
    log("cockpit: usage snapshot lock could not be created");
    return false;
  }

  function takeLock(): boolean {
    try {
      mkdirSync(options.dir, { recursive: true, mode: 0o700 });
    } catch {
      return lockFailed();
    }
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") return lockFailed();
      try {
        // A lock older than the run's own timeout belongs to a process that died.
        if (now() - statSync(lockPath).mtimeMs < timeoutMs + 30_000)
          return false;
        unlinkSync(lockPath);
        return takeLock();
      } catch {
        return false;
      }
    }
  }

  return {
    isRunning: () => running,
    lastFailure: () => (failureKey ? t(lang(), failureKey) : null),
    maybeStart(reading) {
      const due =
        reading.ageSeconds === null || reading.ageSeconds >= REFRESH_AFTER_S;
      if (!due || running) return false;
      if (failedAt !== null && now() - failedAt < retryMs) return false;
      if (!takeLock()) return false;
      running = true;
      void run(interpreter, [options.script], {
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
      })
        .then(() => {
          failureKey = null;
          failedAt = null;
        })
        .catch((err: NodeJS.ErrnoException & { killed?: boolean }) => {
          failedAt = now();
          failureKey = err?.killed
            ? "usage.refreshTimeout"
            : "usage.refreshFailed";
          log(`cockpit: usage snapshot refresh failed (${t("en", failureKey)})`);
        })
        .finally(() => {
          running = false;
          try {
            unlinkSync(lockPath);
          } catch {
            // already gone
          }
        });
      return true;
    },
  };
}
