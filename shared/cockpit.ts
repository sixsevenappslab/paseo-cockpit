import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Contracts shared by the daemon (handlers) and the app (screen). Plain values and Zod only.

export const ROW_STATES = [
  "waiting",
  "working",
  "review",
  "idle",
  "blocked",
  "error",
  "dead",
] as const;
export type RowState = (typeof ROW_STATES)[number];

export const HARNESS_NAMES = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
] as const;
export type HarnessName = (typeof HARNESS_NAMES)[number];

export const PullRequest = z.object({
  number: z.number().int().positive(),
  state: z.enum(["open", "draft", "merged", "closed"]),
});
export type PullRequestT = z.infer<typeof PullRequest>;

export const REPLY_HINT_KINDS = [
  "question",
  "input",
  "options",
  "ok",
  "continue",
] as const;
export type ReplyHintKindT = (typeof REPLY_HINT_KINDS)[number];

export const ReplyHint = z.object({
  kind: z.enum(REPLY_HINT_KINDS),
  label: z.string(),
  options: z.array(z.string()).max(4).optional(),
});
export type ReplyHintT = z.infer<typeof ReplyHint>;

export const Row = z.object({
  source: z.enum(["paseo", "tmux"]),
  /** Paseo agent id, or the tmux pane id (`%12`) */
  ref: z.string(),
  name: z.string(),
  summary: z.string().nullable().optional(),
  replyHint: ReplyHint.nullable().optional(),
  githubRepo: z.string().nullable().optional(),
  /** side branch the session works on; null on the default branch */
  branch: z.string().nullable().optional(),
  pr: PullRequest.nullable().optional(),
  activeSubagents: z.number().nullable().optional(),
  subagentsPartial: z.boolean().optional(),
  harness: z.string(),
  model: z.string().nullable(),
  context: z
    .object({
      usedTokens: z.number().finite().nonnegative().nullable(),
      maxTokens: z.number().finite().positive().nullable(),
    })
    .nullable()
    .optional(),
  thinking: z.string().nullable().optional(),
  mode: z.string().nullable().optional(),
  cwd: z.string().nullable().optional(),
  project: z.string().nullable(),
  projectKey: z.string().nullable().optional(),
  workspace: z.string().nullable(),
  state: z.enum(ROW_STATES),
  /** error text (<= 120 chars), plain text */
  detail: z.string().nullable(),
  /** epoch s; only while the agent is working */
  runningSince: z.number().nullable(),
  /** epoch s of the last update; null when unknown */
  lastActivity: z.number().nullable(),
  /** null on tmux rows: the count only exists for Paseo agents */
  subagents: z.number().nullable(),
  parentRef: z.string().nullable(),
  /** set by the client when it merges sessions from several hosts; remote rows are open-only */
  host: z
    .object({ id: z.string(), label: z.string(), remote: z.boolean() })
    .optional(),
  /** tmux only: days without activity */
  idleDays: z.number().nullable(),
});
export type RowT = z.infer<typeof Row>;

/** Every source says how it is doing; a failed one is "unknown" with its reason, never omitted. */
export const SourceStatus = z.object({
  status: z.enum(["ok", "unknown", "disabled"]),
  detail: z.string().optional(),
  ageSeconds: z.number().optional(),
});
export type SourceStatusT = z.infer<typeof SourceStatus>;

const Window = z.object({
  input: z.number(),
  output: z.number(),
  cache_read: z.number(),
  cache_write: z.number(),
  messages: z.number(),
});

export const HarnessQuota = z.object({
  harness: z.enum(HARNESS_NAMES),
  status: z.enum(["ok", "unknown"]),
  detail: z.string().optional(),
  /** epoch s of the newest data behind the numbers */
  dataUntil: z.number().nullable(),
  windows: z.object({ "1d": Window, "7d": Window, "30d": Window }).nullable(),
});
export type HarnessQuotaT = z.infer<typeof HarnessQuota>;

export const LOGIN_CLIS = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
] as const;
export const Login = z.object({
  cli: z.enum(LOGIN_CLIS),
  status: z.enum(["ok", "caducado", "ausente", "desconocido"]),
  detail: z.string(),
  /** age of the credential file in days; null when it does not exist */
  ageDays: z.number().nullable(),
});
export type LoginT = z.infer<typeof Login>;

export const HarnessSize = z.object({
  harness: z.enum(HARNESS_NAMES),
  status: z.enum(["ok", "absent", "unknown"]),
  detail: z.string().optional(),
  instructionsFile: z.string().nullable(),
  instructionsBytes: z.number().nullable(),
  skills: z.number().nullable(),
  hooks: z.number().nullable(),
  /** Adapters without registered hooks show "0 (sin hooks)" instead of "desconocido". */
  hooksSupported: z.boolean(),
});
export type HarnessSizeT = z.infer<typeof HarnessSize>;

export const AccountBalance = z.object({
  id: z.string(),
  label: z.string(),
  shortLabel: z.string().optional(),
  used: z.number().finite().nullable().optional(),
  remaining: z.number().finite().nullable().optional(),
  limit: z.number().finite().nullable().optional(),
  unit: z.string(),
  resetsAt: z.string().nullable().optional(),
  tone: z
    .enum(["default", "ok", "warning", "danger"])
    .catch("default")
    .optional(),
});
export type AccountBalanceT = z.infer<typeof AccountBalance>;

export const AccountQuota = z.object({
  id: z.string(),
  sourceId: z.string(),
  sourceLabel: z.string(),
  accountLabel: z.string().nullable(),
  fetchedAt: z.string(),
  refresh: z.enum(["manual", "automatic"]).optional(),
  status: z.enum(["available", "unavailable", "error", "not_fetched"]),
  planLabel: z.string().nullable(),
  windows: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      usedPct: z.number().min(0).nullable().optional(),
      remainingPct: z.number().min(0).max(100).nullable().optional(),
      resetsAt: z.string().nullable().optional(),
    }),
  ),
  balances: z.array(AccountBalance).optional(),
});
export type AccountQuotaT = z.infer<typeof AccountQuota>;
export const AccountQuotas = z.object({
  status: z.enum(["ok", "unknown"]),
  detail: z.string().nullable(),
  reports: z.array(AccountQuota),
});
export type AccountQuotasT = z.infer<typeof AccountQuotas>;

export const Overview = z.object({
  generatedAt: z.number(),
  rows: z.array(Row),
  sources: z.object({
    paseo: SourceStatus,
    quota: SourceStatus,
    logins: SourceStatus,
    harness: SourceStatus,
  }),
  quota: z.array(HarnessQuota).nullable(),
  accountQuotas: AccountQuotas.optional(),
  logins: z.array(Login).nullable(),
  harness: z.array(HarnessSize).nullable(),
  /** a snapshot refresh is running in the background; the next poll picks the file up */
  refreshing: z.boolean(),
  /** true when COCKPIT_USAGE_SCRIPT is set on the daemon (never exposes the path) */
  usageScriptConfigured: z.boolean().optional(),
});
export type OverviewT = z.infer<typeof Overview>;

export const overview = defineRpc({
  name: "cockpit.overview",
  input: z.strictObject({
    locale: z.string().max(32).optional(),
  }),
  output: Overview,
});

export const SECTION_KEYS = [
  "waiting",
  "problems",
  "working",
  "review",
  "idle",
  "dead",
] as const;
export const SectionKey = z.enum(SECTION_KEYS);
export type SectionKeyT = z.infer<typeof SectionKey>;
export const Surface = z.enum(["screen", "sidebar"]);
export type SurfaceT = z.infer<typeof Surface>;
export const Prefs = z.object({
  collapsed: z.object({
    screen: z.array(SectionKey).max(SECTION_KEYS.length),
    sidebar: z.array(SectionKey).max(SECTION_KEYS.length),
  }),
});
export type PrefsT = z.infer<typeof Prefs>;

export const prefsGet = defineRpc({
  name: "cockpit.prefs.get",
  input: z.strictObject({}),
  output: Prefs,
});

export const prefsSet = defineRpc({
  name: "cockpit.prefs.set",
  input: z.strictObject({
    surface: Surface,
    section: SectionKey,
    collapsed: z.boolean(),
  }),
  output: Prefs,
});

export const ACTIONS = [
  "message",
  "continue",
  "ok",
  "shortcut",
  "archive",
  "clear",
] as const;
export type ActionT = (typeof ACTIONS)[number];
/** Clear archives the session after opening a fresh one, so it carries the same risks. */
export const archivesSession = (action: ActionT) =>
  action === "archive" || action === "clear";
export const ShortcutId = z
  .string()
  .trim()
  .regex(/^[a-z0-9_-]{1,32}$/);
export type ShortcutIdT = z.infer<typeof ShortcutId>;
export const Risk = z.enum(["interruption", "subagents"]);
export type RiskT = z.infer<typeof Risk>;
const Target = z.strictObject({
  source: z.literal("paseo"),
  ref: z.string().min(1).max(100),
});
const Targets = z
  .array(Target)
  .min(1)
  .max(30)
  .refine(
    (items) => new Set(items.map((item) => item.ref)).size === items.length,
    "Duplicate sessions.",
  );
export const PrepareInput = z
  .strictObject({
    action: z.enum(ACTIONS),
    shortcutId: ShortcutId.optional(),
    targets: Targets,
    locale: z.string().max(32).optional(),
  })
  .superRefine((input, context) => {
    if (input.action === "shortcut" && !input.shortcutId) {
      context.addIssue({
        code: "custom",
        message: "Shortcut action requires shortcutId.",
      });
    } else if (input.action !== "shortcut" && input.shortcutId !== undefined) {
      context.addIssue({
        code: "custom",
        message: "shortcutId is only valid for shortcut actions.",
      });
    }
  });
const Child = z.object({
  ref: z.string(),
  name: z.string(),
  status: z.string(),
});
export const PreparedTarget = Target.extend({
  name: z.string(),
  status: z.string(),
  seen: z.string(),
  active: z.boolean(),
  risks: z.array(Risk),
  children: z.array(Child),
});
export const Preparation = z.object({
  reviewId: z.string(),
  action: z.enum(ACTIONS),
  shortcutId: ShortcutId.optional(),
  shortcutLabel: z.string().optional(),
  targets: z.array(PreparedTarget),
  expiresAt: z.number(),
});
export type PreparationT = z.infer<typeof Preparation>;
export const ActInput = z
  .strictObject({
    reviewId: z.string().min(1).max(100),
    operationId: z.string().min(1).max(100),
    action: z.enum(ACTIONS),
    shortcutId: ShortcutId.optional(),
    targets: z
      .array(Target.extend({ seen: z.string() }))
      .min(1)
      .max(30),
    text: z.string().max(8000).optional(),
    acknowledgeInterruption: z.boolean(),
    confirmArchive: z.boolean(),
    confirmedRisks: z.array(Risk).max(2),
    locale: z.string().max(32).optional(),
  })
  .superRefine((input, context) => {
    if (new Set(input.targets.map((t) => t.ref)).size !== input.targets.length)
      context.addIssue({ code: "custom", message: "Duplicate sessions." });
    if (input.action === "message") {
      if (!input.text?.trim())
        context.addIssue({
          code: "custom",
          message: "Message requires text.",
        });
      if (input.shortcutId !== undefined)
        context.addIssue({
          code: "custom",
          message: "shortcutId is not allowed for message actions.",
        });
    } else if (input.action === "shortcut") {
      if (!input.shortcutId)
        context.addIssue({
          code: "custom",
          message: "Shortcut action requires shortcutId.",
        });
      if (input.text !== undefined)
        context.addIssue({
          code: "custom",
          message: "Text is not allowed for shortcut actions.",
        });
    } else {
      if (input.text !== undefined)
        context.addIssue({
          code: "custom",
          message: "Text is not allowed for this action.",
        });
      if (input.shortcutId !== undefined)
        context.addIssue({
          code: "custom",
          message: "shortcutId is only valid for shortcut actions.",
        });
    }
  });
export type ActInputT = z.infer<typeof ActInput>;
export const ActionResult = z.object({
  operationId: z.string(),
  results: z.array(
    z.object({
      ref: z.string(),
      name: z.string(),
      status: z.enum([
        "accepted",
        "archived",
        "detached",
        "rejected",
        "failed",
        "unknown",
        "not_run",
      ]),
      reason: z.string(),
    }),
  ),
});
export type ActionResultT = z.infer<typeof ActionResult>;
export const prepare = defineRpc({
  name: "cockpit.prepare",
  input: PrepareInput,
  output: Preparation,
});
export const act = defineRpc({
  name: "cockpit.act",
  input: ActInput,
  output: ActionResult,
});

// Resume a session once its official quota is back. Sends the configured continue prompt at most once.
export const RESUME_STATUSES = [
  "waiting",
  "dispatching",
  "sent",
  "cancelled",
  "superseded",
  "expired",
  "unknown_no_retry",
] as const;
export const ResumeJob = z.object({
  jobId: z.string(),
  ref: z.string(),
  name: z.string(),
  status: z.enum(RESUME_STATUSES),
  reason: z.string(),
  /** epoch ms of the next quota check; null once the job is no longer waiting */
  nextCheck: z.number().nullable(),
  /** windows that were exhausted when the job was scheduled, with their reset (epoch ms) */
  blocking: z.array(z.object({ id: z.string(), resetsAt: z.number() })),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type ResumeJobT = z.infer<typeof ResumeJob>;
export const ResumeScheduleResult = z.object({
  job: ResumeJob.nullable(),
  reason: z.string(),
});
export type ResumeScheduleResultT = z.infer<typeof ResumeScheduleResult>;
export const ResumeList = z.object({
  available: z.boolean(),
  detail: z.string().nullable(),
  jobs: z.array(ResumeJob),
});
export type ResumeListT = z.infer<typeof ResumeList>;
export const resumeSchedule = defineRpc({
  name: "cockpit.resume.schedule",
  input: z.strictObject({
    target: Target,
    locale: z.string().max(32).optional(),
  }),
  output: ResumeScheduleResult,
});
export const resumeList = defineRpc({
  name: "cockpit.resume.list",
  input: z.strictObject({
    locale: z.string().max(32).optional(),
  }),
  output: ResumeList,
});
export const resumeCancel = defineRpc({
  name: "cockpit.resume.cancel",
  input: z.strictObject({
    jobId: z.string().min(1).max(100),
    locale: z.string().max(32).optional(),
  }),
  output: ResumeScheduleResult,
});
