import type { PluginHandlerContext } from "@getpaseo/plugin/server";

type PaseoApi = PluginHandlerContext["paseo"];
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type {
  ResumeJobT,
  ResumeListT,
  ResumeScheduleResultT,
} from "../shared/cockpit";
import { ActionFailure, type createActions } from "./act";
import { realExecFile, type ExecFileFn } from "./exec";
import {
  defaultPaseoHome,
  paseoCliArgs,
  resolvePaseoCli,
  type PaseoCliCommand,
} from "./paseo-cli";
import { effectiveContinuePrompt, t, type Language } from "../shared/i18n";
import {
  DEFAULT_COCKPIT_SETTINGS,
  type CockpitSettingsT,
} from "../shared/settings";
import { withTimeout } from "./timeout";

// Wait for the session's official quota to come back, then send one configured continue prompt.
// The official reading is `paseo usage --agent <id> --refresh --json`; jobs live in a private
// state file, and a job that may have been dispatched is never sent again.

export const QUOTA_TIMEOUT_MS = 20_000;
export const QUOTA_FRESH_MS = 5 * 60_000;
export const TICK_MS = 30_000;
export const RESET_GRACE_MS = 60_000;
export const MIN_BACKOFF_MS = 2 * 60_000;
export const MAX_BACKOFF_MS = 60 * 60_000;
export const MAX_CHECKS = 20;
export const MAX_WAIT_MS = 8 * 24 * 3600_000;
export const STALE_DISPATCH_MS = 5 * 60_000;
export const KEEP_FINISHED_MS = 7 * 24 * 3600_000;
export const MAX_ACTIVE = 30;
const LOCK_STALE_MS = 30_000;
const DISPATCH_TIMEOUT_MS = 90_000;
const REF = /^[A-Za-z0-9_-]{1,100}$/;

// Only the fields used below survive parsing: no icon, account, email or details.
const UsageWindow = z.object({
  id: z.string(),
  usedPct: z.number().nullish(),
  remainingPct: z.number().nullish(),
  resetsAt: z.string().nullish(),
});
const UsageEntry = z.object({
  id: z.string().min(1).max(300),
  sourceId: z.string(),
  fetchedAt: z.string(),
  successfulAt: z.string().optional(),
  report: z.discriminatedUnion("status", [
    z.object({ status: z.literal("available"), windows: z.array(UsageWindow) }),
    z.object({ status: z.literal("unavailable") }),
    z.object({ status: z.literal("error") }),
    z.object({ status: z.literal("not_fetched") }),
  ]),
});

export interface QuotaWindow {
  id: string;
  usedPct: number | null;
  remainingPct: number | null;
  /** epoch ms; null when the provider gave no usable reset time */
  resetsAt: number | null;
}
export type QuotaReading =
  | { ok: true; reportId: string; sourceId: string; windows: QuotaWindow[] }
  | { ok: false; reason: string };

/** The argv is fixed; the only variable is an agent id already checked against REF. */
export async function readAgentQuota(
  ref: string,
  options: {
    execFile?: ExecFileFn;
    now?: () => number;
    cli?: PaseoCliCommand;
    paseoHome?: string;
    lang?: Language;
  } = {},
): Promise<QuotaReading> {
  const lang = options.lang ?? "en";
  if (!REF.test(ref))
    return { ok: false, reason: t(lang, "resume.errInvalidId") };
  const now = options.now ?? Date.now;
  const cli = options.cli ?? resolvePaseoCli();
  const command = paseoCliArgs(
    cli,
    ["usage", "--agent", ref, "--refresh", "--json"],
    options.paseoHome ?? defaultPaseoHome(),
  );
  let stdout: string;
  try {
    ({ stdout } = await (options.execFile ?? realExecFile)(
      command.file,
      command.args,
      { timeout: QUOTA_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
    ));
  } catch {
    return { ok: false, reason: t(lang, "resume.errQuotaRead") };
  }
  let parsed;
  try {
    parsed = z.array(UsageEntry).safeParse(JSON.parse(stdout));
  } catch {
    return { ok: false, reason: t(lang, "resume.errQuotaUnreadable") };
  }
  if (!parsed.success)
    return { ok: false, reason: t(lang, "resume.errQuotaUnreadable") };
  if (parsed.data.length !== 1)
    return {
      ok: false,
      reason:
        parsed.data.length === 0
          ? t(lang, "resume.errQuotaNone")
          : t(lang, "resume.errQuotaMultiple"),
    };
  const entry = parsed.data[0];
  if (entry.report.status !== "available")
    return { ok: false, reason: t(lang, "resume.errQuotaUnavailable") };
  const fetched = Date.parse(entry.fetchedAt);
  const succeeded = entry.successfulAt ? Date.parse(entry.successfulAt) : NaN;
  // A stale cached answer is not evidence: both stamps must describe a read made just now.
  if (
    !Number.isFinite(fetched) ||
    !Number.isFinite(succeeded) ||
    succeeded < fetched ||
    now() - fetched > QUOTA_FRESH_MS ||
    fetched - now() > 60_000
  )
    return { ok: false, reason: t(lang, "resume.errQuotaStale") };
  return {
    ok: true,
    reportId: entry.id,
    sourceId: entry.sourceId,
    windows: entry.report.windows.map((w) => {
      const reset = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
      return {
        id: w.id,
        usedPct: typeof w.usedPct === "number" ? w.usedPct : null,
        remainingPct:
          typeof w.remainingPct === "number" ? w.remainingPct : null,
        resetsAt: Number.isFinite(reset) ? reset : null,
      };
    }),
  };
}

/** 5 h and weekly always apply; model-scoped windows only when they name the session's model. */
export function applicableWindows(
  windows: QuotaWindow[],
  model: string | null,
) {
  const family = (model ?? "").toLowerCase();
  return windows.filter((w) => {
    if (w.id === "five_hour" || w.id === "weekly") return true;
    const scope = w.id.startsWith("weekly_model_")
      ? w.id.slice("weekly_model_".length)
      : w.id.includes(":")
        ? w.id.slice(0, w.id.indexOf(":"))
        : null;
    return !!scope && !!family && family.includes(scope.toLowerCase());
  });
}

export const exhausted = (w: QuotaWindow) =>
  (w.usedPct !== null && w.usedPct >= 100) ||
  (w.remainingPct !== null && w.remainingPct <= 0);
const hasCapacity = (w: QuotaWindow) =>
  w.usedPct !== null && w.remainingPct !== null && !exhausted(w);

const Agent = z.object({
  id: z.string(),
  title: z.string().nullish(),
  provider: z.string(),
  model: z.string().nullish(),
  cwd: z.string().nullish(),
  status: z.enum(["idle", "running", "initializing", "error", "closed"]),
  archivedAt: z.string().nullish(),
  lastUserMessageAt: z.string().nullish(),
  lastError: z.string().nullish(),
  activeTurn: z.object({ turnId: z.string().nullish() }).nullish(),
  pendingPermissions: z.array(z.unknown()),
});
type AgentT = z.infer<typeof Agent>;

const settledStatus = (status: AgentT["status"]) =>
  status === "closed" ? "idle" : status;

/** What must stay the same between scheduling and sending. Not updatedAt: it moves on its own. */
export function resumeFingerprint(agent: AgentT) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        lastUserMessageAt: agent.lastUserMessageAt ?? null,
        status: settledStatus(agent.status),
        turn: agent.activeTurn?.turnId ?? null,
        permissions: agent.pendingPermissions.length,
        archivedAt: agent.archivedAt ?? null,
        error: agent.lastError
          ? createHash("sha256").update(agent.lastError).digest("hex")
          : null,
      }),
    )
    .digest("hex");
}

const Window = z.object({ id: z.string(), resetsAt: z.number() });
const Job = z.object({
  jobId: z.string(),
  ref: z.string(),
  name: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  cwd: z.string().nullable(),
  fingerprint: z.string(),
  reportId: z.string(),
  blocking: z.array(Window),
  createdAt: z.number(),
  updatedAt: z.number(),
  nextCheck: z.number(),
  checks: z.number(),
  status: z.enum([
    "waiting",
    "dispatching",
    "sent",
    "cancelled",
    "superseded",
    "expired",
    "unknown_no_retry",
  ]),
  reason: z.string(),
  owner: z.string().nullable(),
});
type JobT = z.infer<typeof Job>;
const StoreFile = z.object({ version: z.literal(1), jobs: z.array(Job) });
const ACTIVE = new Set<JobT["status"]>(["waiting", "dispatching"]);

class StoreUnreadable extends Error {}

export function createJobStore(dir: string) {
  const file = join(dir, "resume-jobs.json");
  const lockFile = join(dir, "resume-jobs.lock");
  function read(): JobT[] {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new StoreUnreadable();
    }
    let parsed;
    try {
      parsed = StoreFile.safeParse(JSON.parse(text));
    } catch {
      throw new StoreUnreadable();
    }
    // A damaged file is left as is: dispatching from a guess could send twice.
    if (!parsed.success) throw new StoreUnreadable();
    return parsed.data.jobs;
  }
  function write(jobs: JobT[]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, JSON.stringify({ version: 1, jobs }, null, 1));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  }
  const readToken = (path: string) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  };
  /**
   * Removes an abandoned lock only if the file moved aside is still that same lock.
   * TODO(2026-11-01): a third process can take the lock between rename and link; the
   * claim re-read before sending still prevents a double send. Revisit if it ever shows up.
   */
  function breakStale(): void {
    let token: string | null;
    try {
      // The lock only spans a read-modify-write, so an old one belongs to a dead holder.
      if (Date.now() - statSync(lockFile).mtimeMs <= LOCK_STALE_MS) return;
      token = readToken(lockFile);
    } catch {
      return;
    }
    const aside = `${lockFile}.${randomUUID()}.stale`;
    try {
      renameSync(lockFile, aside);
    } catch {
      return;
    }
    if (readToken(aside) !== token) {
      // Another process replaced it meanwhile: put its lock back unless a newer one exists.
      try {
        linkSync(aside, lockFile);
      } catch {
        // a newer lock exists; that holder keeps it
      }
    }
    try {
      unlinkSync(aside);
    } catch {
      // already gone
    }
  }
  function acquire(): string | null {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = `${process.pid}:${randomUUID()}`;
      try {
        const fd = openSync(lockFile, "wx", 0o600);
        try {
          writeSync(fd, token);
        } finally {
          closeSync(fd);
        }
        return token;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") return null;
        breakStale();
      }
    }
    return null;
  }
  /** Atomic read-modify-write; returns null when another writer holds the lock. */
  function update<T>(change: (jobs: JobT[]) => T): T | null {
    const token = acquire();
    if (!token) return null;
    try {
      const jobs = read();
      const result = change(jobs);
      write(jobs);
      return result;
    } finally {
      // Never release a lock that is no longer ours.
      if (readToken(lockFile) === token)
        try {
          unlinkSync(lockFile);
        } catch {
          // already gone
        }
    }
  }
  return { read, update, file };
}

export function jobView(job: JobT): ResumeJobT {
  return {
    jobId: job.jobId,
    ref: job.ref,
    name: job.name,
    status: job.status,
    reason: job.reason,
    nextCheck: job.status === "waiting" ? job.nextCheck : null,
    blocking: job.blocking,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

export function backoff(checks: number) {
  return Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * 2 ** Math.min(checks, 10));
}

type Actions = Pick<ReturnType<typeof createActions>, "prepare" | "act">;
type AgentsApi = Pick<PaseoApi, "agents" | "workspaces">;

export function createResumeScheduler(deps: {
  dir: string;
  actionsFor: (paseo: AgentsApi) => Actions;
  execFile?: ExecFileFn;
  now?: () => number;
  log?: (line: string) => void;
  cli?: PaseoCliCommand;
  paseoHome?: string;
  getSettings?: () => CockpitSettingsT;
  getLanguage?: (locale?: string) => Language;
}) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const getSettings = deps.getSettings ?? (() => DEFAULT_COCKPIT_SETTINGS);
  const getLang = (locale?: string): Language =>
    deps.getLanguage ? deps.getLanguage(locale) : "en";
  const store = createJobStore(deps.dir);
  const self = randomUUID();
  let paseo: AgentsApi | null = null;
  let running: Promise<void> | null = null;
  const quota = (ref: string, lang: Language = getLang()) =>
    readAgentQuota(ref, {
      execFile: deps.execFile,
      now,
      cli: deps.cli,
      paseoHome: deps.paseoHome,
      lang,
    });

  async function snapshot(api: AgentsApi, ref: string): Promise<AgentT | null> {
    try {
      const result = await withTimeout(api.agents.ref(ref).refresh(), 6000);
      const parsed = Agent.safeParse(result?.agent);
      return parsed.success && parsed.data.id === ref ? parsed.data : null;
    } catch {
      return null;
    }
  }
  function blocked(agent: AgentT, lang: Language): string | null {
    if (agent.archivedAt) return t(lang, "resume.errArchived");
    if (
      agent.status === "running" ||
      agent.status === "initializing" ||
      agent.activeTurn?.turnId
    )
      return t(lang, "resume.errWorking");
    if (agent.pendingPermissions.length)
      return t(lang, "resume.errPermission");
    return null;
  }
  function finish(
    jobId: string,
    status: JobT["status"],
    reason: string,
    onlyOwner = false,
  ) {
    const done = store.update((jobs) => {
      const job = jobs.find((j) => j.jobId === jobId);
      if (!job) return false;
      if (onlyOwner && (job.status !== "dispatching" || job.owner !== self))
        return false;
      if (!onlyOwner && job.status !== "waiting") return false;
      Object.assign(job, { status, reason, updatedAt: now() });
      return true;
    });
    if (done) log(`cockpit resume: job ${jobId} -> ${status}`);
    return done;
  }
  function later(jobId: string, reason: string, at: number, counted = true) {
    const lang = getLang();
    store.update((jobs) => {
      const job = jobs.find((j) => j.jobId === jobId);
      if (!job || job.status !== "waiting") return;
      if (counted) job.checks += 1;
      if (job.checks >= MAX_CHECKS || now() - job.createdAt > MAX_WAIT_MS) {
        Object.assign(job, {
          status: "expired",
          reason: t(lang, "resume.errExpired", { checks: job.checks, reason }),
          updatedAt: now(),
        });
        log(`cockpit resume: job ${jobId} -> expired`);
        return;
      }
      Object.assign(job, { nextCheck: at, reason, updatedAt: now() });
    });
  }

  async function schedule(
    api: AgentsApi,
    ref: string,
    locale?: string,
  ): Promise<ResumeScheduleResultT> {
    // Keep a long-lived plugin client attached (Paseo 0.23+ `server.paseo`) instead
    // of replacing it with a caller-scoped RPC client that closes on return.
    paseo ??= api;
    const lang = getLang(locale);
    const refuse = (reason: string): ResumeScheduleResultT => ({
      job: null,
      reason,
    });
    if (!REF.test(ref)) return refuse(t(lang, "resume.errInvalidId"));
    let jobs: JobT[];
    try {
      jobs = store.read();
    } catch {
      return refuse(t(lang, "resume.errStoreUnreadable"));
    }
    if (jobs.some((j) => j.ref === ref && ACTIVE.has(j.status)))
      return refuse(t(lang, "resume.errAlreadyScheduled"));
    if (jobs.filter((j) => ACTIVE.has(j.status)).length >= MAX_ACTIVE)
      return refuse(t(lang, "resume.errTooMany"));
    const agent = await snapshot(api, ref);
    if (!agent) return refuse(t(lang, "resume.errUnverifiable"));
    const busy = blocked(agent, lang);
    if (busy) return refuse(busy);
    const provider = agent.provider.split("/")[0];
    const reading = await quota(ref, lang);
    if (!reading.ok)
      return refuse(t(lang, "resume.errQuotaSuffix", { reason: reading.reason }));
    if (reading.sourceId !== provider)
      return refuse(t(lang, "resume.errProviderMismatch"));
    const windows = applicableWindows(reading.windows, agent.model ?? null);
    const empty = windows.filter(exhausted);
    if (!empty.length)
      return refuse(
        windows.length
          ? t(lang, "resume.errHasRoom")
          : t(lang, "resume.errNoWindows"),
      );
    // The blocking resets must be known and ahead; otherwise the wait would be a guess.
    if (empty.some((w) => w.resetsAt === null || w.resetsAt <= now()))
      return refuse(t(lang, "resume.errNoReset"));
    const blocking = empty.map((w) => ({ id: w.id, resetsAt: w.resetsAt! }));
    // The latest reset wins: a blocked week outlasts the 5 h window.
    const nextCheck =
      Math.max(...blocking.map((w) => w.resetsAt)) + RESET_GRACE_MS;
    const job: JobT = {
      jobId: randomUUID(),
      ref,
      name: (agent.title || agent.id).slice(0, 160),
      provider: agent.provider,
      model: agent.model ?? null,
      cwd: agent.cwd ?? null,
      fingerprint: resumeFingerprint(agent),
      reportId: reading.reportId,
      blocking,
      createdAt: now(),
      updatedAt: now(),
      nextCheck,
      checks: 0,
      status: "waiting",
      reason: t(lang, "resume.reasonWaiting"),
      owner: null,
    };
    let stored: boolean | null;
    try {
      stored = store.update((current) => {
        if (current.some((j) => j.ref === ref && ACTIVE.has(j.status)))
          return false;
        const keep = current.filter(
          (j) => ACTIVE.has(j.status) || now() - j.updatedAt < KEEP_FINISHED_MS,
        );
        current.splice(0, current.length, ...keep, job);
        return true;
      });
    } catch {
      return refuse(t(lang, "resume.errSaveFailed"));
    }
    if (!stored) return refuse(t(lang, "resume.errSaveRetry"));
    log(
      `cockpit resume: job ${job.jobId} scheduled for ${new Date(nextCheck).toISOString()}`,
    );
    return { job: jobView(job), reason: t(lang, "resume.scheduled") };
  }

  function list(locale?: string): ResumeListT {
    const lang = getLang(locale);
    try {
      return {
        available: true,
        detail: null,
        jobs: store
          .read()
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, 50)
          .map(jobView),
      };
    } catch {
      return {
        available: false,
        detail: t(lang, "resume.errStoreUnreadableShort"),
        jobs: [],
      };
    }
  }

  function cancel(jobId: string, locale?: string): ResumeScheduleResultT {
    const lang = getLang(locale);
    let result: { job: JobT | null; reason: string } | null;
    try {
      result = store.update((jobs) => {
        const job = jobs.find((j) => j.jobId === jobId);
        if (!job) return { job: null, reason: t(lang, "resume.cancelNotFound") };
        if (job.status === "dispatching")
          return {
            job,
            reason: t(lang, "resume.cancelDispatching"),
          };
        if (job.status !== "waiting")
          return { job, reason: t(lang, "resume.cancelFinished") };
        Object.assign(job, {
          status: "cancelled",
          reason: t(lang, "resume.cancelledReason"),
          updatedAt: now(),
        });
        return { job, reason: t(lang, "resume.cancelledOk") };
      });
    } catch {
      return { job: null, reason: t(lang, "resume.errStoreUnreadableShort") };
    }
    if (!result)
      return {
        job: null,
        reason: t(lang, "resume.cancelBusy"),
      };
    if (result.job?.status === "cancelled")
      log(`cockpit resume: job ${jobId} -> cancelled`);
    return {
      job: result.job ? jobView(result.job) : null,
      reason: result.reason,
    };
  }

  /** Nothing was sent: hand the claimed job back to the queue with backoff. */
  function release(jobId: string, reason: string) {
    const lang = getLang();
    const done = store.update((jobs) => {
      const job = jobs.find((j) => j.jobId === jobId);
      if (!job || job.status !== "dispatching" || job.owner !== self)
        return false;
      job.checks += 1;
      if (job.checks >= MAX_CHECKS || now() - job.createdAt > MAX_WAIT_MS) {
        Object.assign(job, {
          status: "expired",
          owner: null,
          reason: t(lang, "resume.releaseExpired", { checks: job.checks }),
          updatedAt: now(),
        });
        return true;
      }
      Object.assign(job, {
        status: "waiting",
        owner: null,
        nextCheck: now() + backoff(job.checks),
        reason,
        updatedAt: now(),
      });
      return true;
    });
    if (done) log(`cockpit resume: job ${jobId} released (not sent)`);
  }

  /**
   * A dispatch that cannot be confirmed may have reached the session: mark it, never resend.
   * Only by age, so a live holder (at most ~2 min from claim to receipt) is never pre-empted.
   */
  function recover() {
    const lang = getLang();
    store.update((jobs) => {
      for (const job of jobs)
        if (
          job.status === "dispatching" &&
          now() - job.updatedAt > STALE_DISPATCH_MS
        ) {
          Object.assign(job, {
            status: "unknown_no_retry",
            reason: t(lang, "resume.recovered"),
            updatedAt: now(),
          });
          log(
            `cockpit resume: job ${job.jobId} -> unknown_no_retry (recovered)`,
          );
        }
    });
  }

  async function runJob(api: AgentsApi, job: JobT) {
    const lang = getLang();
    const promptText = effectiveContinuePrompt(getSettings(), lang);
    const reading = await quota(job.ref, lang);
    if (!reading.ok)
      return later(job.jobId, reading.reason, now() + backoff(job.checks));
    if (reading.reportId !== job.reportId)
      return finish(
        job.jobId,
        "superseded",
        t(lang, "resume.supersededAccount"),
      );
    const windows = applicableWindows(reading.windows, job.model);
    const missing = job.blocking.some(
      (b) => !windows.some((w) => w.id === b.id),
    );
    if (missing || !windows.length)
      return later(
        job.jobId,
        t(lang, "resume.missingWindows"),
        now() + backoff(job.checks),
      );
    // resetsAt moves to the next window once a reset happens; capacity in every window is the test.
    const full = windows.filter((w) => !hasCapacity(w));
    if (full.length) {
      const resets = full
        .map((w) => w.resetsAt)
        .filter((at): at is number => at !== null && at > now());
      const at = Math.max(
        now() + backoff(job.checks),
        ...resets.map((r) => r + RESET_GRACE_MS),
      );
      return later(job.jobId, t(lang, "resume.stillExhausted"), at);
    }
    const agent = await snapshot(api, job.ref);
    if (!agent)
      return later(
        job.jobId,
        t(lang, "resume.verifyFailed"),
        now() + backoff(job.checks),
      );
    if (blocked(agent, lang) || resumeFingerprint(agent) !== job.fingerprint)
      return finish(
        job.jobId,
        "superseded",
        t(lang, "resume.supersededChanged"),
      );
    const actions = deps.actionsFor(api);
    let review;
    try {
      review = await actions.prepare({
        action: "continue",
        targets: [{ source: "paseo", ref: job.ref }],
        locale: lang,
      });
    } catch {
      return later(
        job.jobId,
        t(lang, "resume.prepareRetry"),
        now() + backoff(job.checks),
      );
    }
    // Claim: from here on a crash means "maybe sent", so the state is durable before the send.
    const claimed = store.update((jobs) => {
      const current = jobs.find((j) => j.jobId === job.jobId);
      if (!current || current.status !== "waiting") return false;
      Object.assign(current, {
        status: "dispatching",
        owner: self,
        reason: t(lang, "resume.dispatching", { prompt: promptText }),
        updatedAt: now(),
      });
      return true;
    });
    if (!claimed) return;
    log(`cockpit resume: job ${job.jobId} -> dispatching`);
    // Last look right before sending: someone may have resumed it in the meantime.
    const last = await snapshot(api, job.ref);
    if (!last || blocked(last, lang) || resumeFingerprint(last) !== job.fingerprint)
      return finish(
        job.jobId,
        "superseded",
        t(lang, "resume.supersededJustBefore"),
        true,
      );
    // The claim must still be ours: a stale-lock race or a recovery elsewhere would show here.
    let mine = false;
    try {
      const current = store.read().find((j) => j.jobId === job.jobId);
      mine = current?.status === "dispatching" && current.owner === self;
    } catch {
      mine = false;
    }
    if (!mine) {
      log(`cockpit resume: job ${job.jobId} claim lost; not sent`);
      return;
    }
    const target = review.targets[0];
    try {
      const result = await withTimeout(
        actions.act({
          reviewId: review.reviewId,
          // One operation per attempt: a requeued job brings a new review.
          operationId: `${job.jobId}:${job.checks}`,
          action: "continue",
          targets: [{ source: "paseo", ref: target.ref, seen: target.seen }],
          acknowledgeInterruption: false,
          confirmArchive: false,
          confirmedRisks: [],
          locale: lang,
        }),
        DISPATCH_TIMEOUT_MS,
      );
      const outcome = result.results[0]?.status;
      if (outcome === "accepted")
        return finish(
          job.jobId,
          "sent",
          t(lang, "resume.sentOk", { prompt: promptText }),
          true,
        );
      if (outcome === "rejected" || outcome === "not_run")
        return release(job.jobId, t(lang, "resume.releaseRevalidate"));
      return finish(
        job.jobId,
        "unknown_no_retry",
        t(lang, "resume.unknownNoRetry"),
        true,
      );
    } catch (error) {
      // ActionFailure is raised before anything is sent; any other failure may follow a send.
      if (error instanceof ActionFailure)
        return release(job.jobId, t(lang, "resume.releaseBeforeSend"));
      return finish(
        job.jobId,
        "unknown_no_retry",
        t(lang, "resume.unknownNoRetry"),
        true,
      );
    }
  }

  async function tick() {
    const api = paseo;
    if (!api) return;
    try {
      recover();
      const due = store
        .read()
        .filter((j) => j.status === "waiting" && j.nextCheck <= now())
        .sort((a, b) => a.nextCheck - b.nextCheck)
        .slice(0, 3);
      // One at a time: a burst of due jobs never becomes a burst of quota reads and sends.
      for (const job of due) await runJob(api, job);
    } catch (error) {
      log(
        `cockpit resume: tick failed (${error instanceof StoreUnreadable ? "unreadable state" : "error"})`,
      );
    }
  }
  function run() {
    running ??= tick().finally(() => {
      running = null;
    });
    return running;
  }
  function start() {
    const timer = setInterval(() => void run(), TICK_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }
  return {
    attach(api: AgentsApi) {
      paseo = api;
    },
    schedule,
    list,
    cancel,
    run,
    start,
    store,
    instance: self,
  };
}
