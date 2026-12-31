import type {
  AccountBalanceT,
  ActionT,
  ActInputT,
  PreparationT,
  RiskT,
  HarnessQuotaT,
  HarnessSizeT,
  LoginT,
  RowState,
  ResumeJobT,
  RowT,
  SectionKeyT,
  SourceStatusT,
} from "../shared/cockpit";
import { archivesSession } from "../shared/cockpit";
import {
  isPendingPermissionDetail,
  t,
  type Language,
  type MessageKey,
} from "../shared/i18n";

// Pure screen logic. No react-native import: node:test runs this file as is.

const SECTION_DEFS: {
  key: SectionKeyT;
  titleKey: MessageKey;
  states: RowState[];
}[] = [
  { key: "waiting", titleKey: "section.waiting", states: ["waiting"] },
  {
    key: "problems",
    titleKey: "section.problems",
    states: ["blocked", "error"],
  },
  { key: "working", titleKey: "section.working", states: ["working"] },
  { key: "review", titleKey: "section.review", states: ["review"] },
  { key: "idle", titleKey: "section.idle", states: ["idle"] },
  { key: "dead", titleKey: "section.dead", states: ["dead"] },
];

export const SECTION_ORDER: {
  key: SectionKeyT;
  title: string;
  states: RowState[];
}[] = SECTION_DEFS.map((s) => ({
  key: s.key,
  title: t("en", s.titleKey),
  states: s.states,
}));

export function sectionTitle(key: SectionKeyT, lang: Language = "en"): string {
  const def = SECTION_DEFS.find((item) => item.key === key);
  return def ? t(lang, def.titleKey) : key;
}

export interface Section {
  key: SectionKeyT;
  title: string;
  rows: RowT[];
}

export function needsAttention(row: RowT): boolean {
  return ["waiting", "blocked", "error"].includes(row.state);
}

export function needsReply(row: RowT): boolean {
  return row.state === "waiting" || Boolean(row.replyHint);
}

export function selectSessionRefs(
  rows: readonly RowT[],
  preset: "all" | "reply" | "review" | "idle" | "waiting" | "blocked",
): string[] {
  return [
    ...new Set(
      rows
        .filter(
          (row) =>
            row.source === "paseo" &&
            !row.host?.remote &&
            (preset === "all"
              ? true
              : preset === "reply"
                ? needsReply(row)
                : row.state === preset),
        )
        .map((row) => row.ref),
    ),
  ];
}

export function attentionSummary(rows: readonly RowT[]) {
  const waiting = rows.filter((row) => row.state === "waiting").length;
  const errors = rows.filter((row) => row.state === "error").length;
  const blocked = rows.filter((row) => row.state === "blocked").length;
  return { total: waiting + errors + blocked, waiting, errors, blocked };
}

export type SidebarCountKind = "blocked" | "review" | "working" | "idle";

export interface SidebarCountItem {
  kind: SidebarCountKind;
  count: number;
  label: string;
}

export interface SidebarSessionCounts {
  total: number;
  blocked: number;
  review: number;
  working: number;
  reply: number;
  idle: number;
  items: SidebarCountItem[];
  accessibilityLabel: string;
}

function isWorking(row: RowT): boolean {
  return (
    row.state === "working" ||
    ((row.state === "idle" || row.state === "review") &&
      (row.activeSubagents ?? 0) > 0)
  );
}

export function sidebarSessionCounts(
  rows: readonly RowT[],
  lang: Language = "en",
): SidebarSessionCounts {
  const blocked = rows.filter(needsAttention).length;
  const working = rows.filter(isWorking).length;
  const review = rows.filter(
    (row) => row.state === "review" && !isWorking(row),
  ).length;
  const reply = rows.filter(needsReply).length;
  const idle = rows.filter(
    (row) => (row.state === "idle" || row.state === "dead") && !isWorking(row),
  ).length;
  const items: SidebarCountItem[] = [
    {
      kind: "blocked",
      count: blocked,
      label: t(
        lang,
        blocked === 1 ? "sidebar.countBlockedOne" : "sidebar.countBlockedMany",
        { n: blocked },
      ),
    },
    {
      kind: "review",
      count: review,
      label: t(lang, "sidebar.countReview", { n: review }),
    },
    {
      kind: "working",
      count: working,
      label: t(lang, "sidebar.countWorking", { n: working }),
    },
    {
      kind: "idle",
      count: idle,
      label: t(
        lang,
        idle === 1 ? "sidebar.countIdleOne" : "sidebar.countIdleMany",
        { n: idle },
      ),
    },
  ];
  return {
    total: rows.length,
    blocked,
    review,
    working,
    reply,
    idle,
    items,
    accessibilityLabel: items.map((item) => item.label).join(", "),
  };
}

export function visibleSessionRows(
  rows: readonly RowT[],
  attentionOnly: boolean | "blocked" | "reply",
  selected: readonly string[],
): RowT[] {
  // Polling may change a selected row's state; keep every selected target visible.
  return rows.filter(
    (row) =>
      !attentionOnly ||
      (attentionOnly === "blocked"
        ? row.state === "blocked"
        : attentionOnly === "reply"
          ? needsReply(row)
          : needsAttention(row)) ||
      (row.source === "paseo" && selected.includes(row.ref)),
  );
}

/** Non-empty sections only, in the fixed order; inside one, the most recently active first. */
export function groupRows(
  rows: readonly RowT[],
  lang: Language = "en",
): Section[] {
  return SECTION_DEFS.map((s) => ({
    key: s.key,
    title: t(lang, s.titleKey),
    rows: rows
      .filter((r) => s.states.includes(r.state))
      .sort(
        (a, b) =>
          (b.lastActivity ?? 0) - (a.lastActivity ?? 0) ||
          a.name.localeCompare(b.name),
      ),
  })).filter((s) => s.rows.length > 0);
}

const STATE_KEYS: Record<RowState, MessageKey> = {
  waiting: "state.waiting",
  working: "state.working",
  review: "state.review",
  idle: "state.idle",
  blocked: "state.blocked",
  error: "state.error",
  dead: "state.dead",
};

export function stateLabel(state: RowState, lang: Language = "en"): string {
  return t(lang, STATE_KEYS[state]);
}

export const STATE_LABEL: Record<RowState, string> = {
  waiting: t("en", "state.waiting"),
  working: t("en", "state.working"),
  review: t("en", "state.review"),
  idle: t("en", "state.idle"),
  blocked: t("en", "state.blocked"),
  error: t("en", "state.error"),
  dead: t("en", "state.dead"),
};

/** Relative time label. Never negative: a clock that runs ahead reads as "now" / "ahora". */
export function ageLabel(seconds: number, lang: Language = "en"): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return t(lang, "common.now");
  if (s < 3600) return t(lang, "common.agoMinutes", { n: Math.floor(s / 60) });
  if (s < 86400) return t(lang, "common.agoHours", { n: Math.floor(s / 3600) });
  return t(lang, "common.agoDays", { n: Math.floor(s / 86400) });
}

/** Duration without "ago": "12 min", "3 h 05 min". */
export function durationLabel(seconds: number, lang: Language = "en"): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return t(lang, "common.durationShort");
  if (s < 3600)
    return t(lang, "common.durationMinutes", { m: Math.floor(s / 60) });
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h < 24
    ? t(lang, "common.durationHours", { h, m: String(m).padStart(2, "0") })
    : t(lang, "common.durationDays", { d: Math.floor(h / 24), h: h % 24 });
}

export function timeLabel(
  row: RowT,
  nowS: number,
  lang: Language = "en",
): string {
  if (row.source === "tmux")
    return row.idleDays !== null
      ? t(lang, "common.noActivityDays", { n: row.idleDays })
      : "—";
  if (row.state === "working" && row.runningSince !== null)
    return t(lang, "common.workingFor", {
      duration: durationLabel(nowS - row.runningSince, lang),
    });
  if (row.lastActivity !== null)
    return t(lang, "common.stoppedAgo", {
      age: ageLabel(nowS - row.lastActivity, lang),
    });
  return "—";
}

export function metaLabel(row: RowT): string {
  const place = [row.project, row.workspace].filter(Boolean).join(" / ");
  return [row.harness, row.model ?? "-", place || "-"].join(" · ");
}

export type GitTone = "success" | "muted" | "accent" | "danger";

/** Repo without its owner, the side branch, and the PR as icon + "#n" + tone. */
export function gitView(row: RowT, lang: Language = "en") {
  const repo = row.githubRepo?.split("/").pop() ?? null;
  const prStateKey: Record<NonNullable<RowT["pr"]>["state"], MessageKey> = {
    open: "git.prOpen",
    draft: "git.prDraft",
    merged: "git.prMerged",
    closed: "git.prClosed",
  };
  const pr = row.pr
    ? {
        label: `#${row.pr.number}`,
        icon:
          row.pr.state === "merged"
            ? "GitMerge"
            : row.pr.state === "closed"
              ? "GitPullRequestClosed"
              : row.pr.state === "draft"
                ? "GitPullRequestDraft"
                : "GitPullRequest",
        tone: (
          {
            open: "success",
            draft: "muted",
            merged: "accent",
            closed: "danger",
          } as const
        )[row.pr.state] as GitTone,
        accessibilityLabel: t(lang, "git.prLabel", {
          n: row.pr.number,
          state: t(lang, prStateKey[row.pr.state]),
        }),
      }
    : null;
  return { repo, branch: row.branch ?? null, pr };
}

export function formatContextMillions(n: number): string {
  const m = Number((n / 1_000_000).toFixed(1));
  return `${m}M`;
}

export function contextView(row: RowT, lang: Language = "en") {
  const used = row.context?.usedTokens;
  const max = row.context?.maxTokens;
  const hasUsed =
    typeof used === "number" && Number.isFinite(used) && used >= 0;
  const hasMax = typeof max === "number" && Number.isFinite(max) && max > 0;
  const ratio = hasUsed && hasMax ? (used / max) * 100 : null;
  const percent = ratio !== null && Number.isFinite(ratio) ? ratio : null;
  const locale = lang === "es" ? "es-ES" : "en-US";
  const exact = (n: number) =>
    n.toLocaleString(locale, { maximumFractionDigits: 0 });
  return {
    label:
      !hasUsed && !hasMax
        ? t(lang, "context.unavailable")
        : t(lang, "context.summary", {
            used: hasUsed ? exact(used) : t(lang, "context.usageUnavailable"),
            max: hasMax ? exact(max) : t(lang, "context.capacityUnavailable"),
            unit: hasUsed || hasMax ? t(lang, "context.tokensSuffix") : "",
            pct:
              percent !== null
                ? t(lang, "context.percentSuffix", {
                    pct: percent.toLocaleString(locale, {
                      maximumFractionDigits: 1,
                    }),
                  })
                : "",
          }),
    percent,
    progress: percent === null ? null : Math.min(100, Math.max(0, percent)),
    maxMillions: hasMax ? formatContextMillions(max) : null,
  };
}

export function sessionSettingsLabel(
  row: RowT,
  lang: Language = "en",
): string | null {
  const thinkingLabels: Record<string, string> = {
    low: t(lang, "thinking.low"),
    medium: t(lang, "thinking.medium"),
    high: t(lang, "thinking.high"),
    xhigh: t(lang, "thinking.xhigh"),
  };
  return (
    [
      row.thinking
        ? t(lang, "settings.reasoning", {
            value: thinkingLabels[row.thinking] ?? row.thinking,
          })
        : null,
      row.mode ? t(lang, "settings.mode", { value: row.mode }) : null,
    ]
      .filter(Boolean)
      .join(" · ") || null
  );
}

export function subagentsLabel(
  row: RowT,
  lang: Language = "en",
): string | null {
  if (row.subagents === null) return null;
  const total = `${row.subagentsPartial ? "≥ " : ""}${
    row.subagents === 1
      ? t(lang, "subagents.one")
      : t(lang, "subagents.many", { n: row.subagents })
  }`;
  return row.activeSubagents
    ? `${total} · ${
        row.activeSubagents === 1
          ? t(lang, "subagents.activeOne")
          : t(lang, "subagents.activeMany", { n: row.activeSubagents })
      }`
    : total;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}G`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

export function formatBytes(n: number): string {
  return n >= 1024 ? `${(n / 1024).toFixed(1)} kB` : `${n} B`;
}

/** A source that failed says so, with its reason and how old the data it has is. */
export function sourceNote(
  source: SourceStatusT,
  lang: Language = "en",
): string | null {
  if (source.status === "ok" || source.status === "disabled") return null;
  const parts = [
    `${t(lang, "common.unknown")}: ${source.detail ?? t(lang, "common.noReason")}`,
  ];
  if (source.ageSeconds !== undefined)
    parts.push(ageLabel(source.ageSeconds, lang));
  return parts.join(" · ");
}

export interface QuotaLine {
  label: string;
  value: string;
}

export interface QuotaView {
  harness: string;
  /** shown dimmed: the snapshot is stale, the numbers are not current */
  dimmed: boolean;
  note: string | null;
  lines: QuotaLine[];
}

export function quotaView(
  q: HarnessQuotaT,
  snapshotAgeS: number | null,
  lang: Language = "en",
): QuotaView {
  const dimmed = q.status === "unknown" && q.windows !== null;
  const lines: QuotaLine[] = [];
  if (q.windows) {
    for (const key of ["1d", "7d", "30d"] as const) {
      const w = q.windows[key];
      const total = w.input + w.output + w.cache_read + w.cache_write;
      lines.push({
        label: key,
        value: t(lang, "quota.uncached", {
          total: formatTokens(total),
          uncached: formatTokens(w.input + w.output),
          msgs: w.messages,
        }),
      });
    }
  }
  let note: string | null = null;
  if (q.status === "unknown") {
    note = `${t(lang, "common.unknown")}: ${q.detail ?? t(lang, "common.noReason")}`;
    if (snapshotAgeS !== null) note += ` · ${ageLabel(snapshotAgeS, lang)}`;
  } else if (q.harness === "claude") note = t(lang, "quota.noPlanPercent");
  else if (q.harness === "opencode" || q.harness === "antigravity")
    note = t(lang, "quota.noQueryableLimit");
  return { harness: q.harness, dimmed, note, lines };
}

const LOGIN_KEYS: Record<LoginT["status"], MessageKey> = {
  ok: "login.ok",
  caducado: "login.stale",
  ausente: "login.missing",
  desconocido: "login.unknown",
};

export function loginLabel(
  status: LoginT["status"],
  lang: Language = "en",
): string {
  return t(lang, LOGIN_KEYS[status]);
}

export const LOGIN_LABEL: Record<LoginT["status"], string> = {
  ok: t("en", "login.ok"),
  caducado: t("en", "login.stale"),
  ausente: t("en", "login.missing"),
  desconocido: t("en", "login.unknown"),
};

export function harnessSizeLine(
  h: HarnessSizeT,
  lang: Language = "en",
): string {
  if (h.status === "absent") return h.detail ?? t(lang, "harness.notInstalled");
  if (
    h.status === "unknown" &&
    h.instructionsBytes === null &&
    h.skills === null &&
    h.hooks === null
  ) {
    return `${t(lang, "common.unknown")}: ${h.detail ?? t(lang, "common.noReason")}`;
  }
  const size =
    h.instructionsBytes === null ? "—" : formatBytes(h.instructionsBytes);
  const skills = h.skills === null ? "—" : String(h.skills);
  const hooksPart = !h.hooksSupported
    ? t(lang, "harness.noHooks")
    : `${h.hooks === null ? "—" : String(h.hooks)} hooks`;
  const line = `${h.instructionsFile ?? t(lang, "harness.instructions")} ${size} · ${skills} skills · ${hooksPart}`;
  return h.status === "unknown"
    ? `${line} · ${t(lang, "harness.partial", {
        detail: h.detail ?? t(lang, "common.noReason"),
      })}`
    : line;
}

export const REFRESH_MS = 15_000;

const ACTION_KEYS: Record<ActionT, MessageKey> = {
  message: "action.message",
  continue: "action.continue",
  ok: "action.ok",
  shortcut: "action.shortcut",
  archive: "action.archive",
  clear: "action.clear",
};

export function actionLabel(action: ActionT, lang: Language = "en"): string {
  return t(lang, ACTION_KEYS[action]);
}

export const ACTION_LABELS: Record<ActionT, string> = {
  message: t("en", "action.message"),
  continue: t("en", "action.continue"),
  ok: t("en", "action.ok"),
  shortcut: t("en", "action.shortcut"),
  archive: t("en", "action.archive"),
  clear: t("en", "action.clear"),
};

export function actionDisabled(
  row: RowT,
  action: ActionT,
  lang: Language = "en",
): string | null {
  if (row.source !== "paseo") return t(lang, "action.disabledTmux");
  if (row.host?.remote) return t(lang, "action.disabledRemote");
  if ((action === "continue" || action === "ok") && row.state === "working")
    return t(lang, "action.disabledWorking");
  if (
    !archivesSession(action) &&
    row.state === "waiting" &&
    isPendingPermissionDetail(row.detail)
  )
    return t(lang, "action.disabledPermission");
  return null;
}

export function harnessColumnsForWidth(
  width: number,
  compact: boolean,
): 1 | 2 | 4 {
  if (compact) return 1;
  // Breakpoints target the content area width (after Paseo's sidebar and padding).
  if (width === 0 || width >= 1040) return 4;
  if (width >= 580) return 2;
  return 1;
}

export function reviewRisks(review: PreparationT): RiskT[] {
  return [...new Set(review.targets.flatMap((target) => target.risks))];
}

export function needsConfirmation(review: PreparationT): boolean {
  return (
    archivesSession(review.action) ||
    review.targets.length > 1 ||
    reviewRisks(review).length > 0
  );
}

export function actionRequest(
  review: PreparationT,
  text: string,
  confirmed: boolean,
  locale?: Language,
): ActInputT {
  const risks = reviewRisks(review);
  return {
    reviewId: review.reviewId,
    operationId: review.reviewId,
    action: review.action,
    ...(review.action === "shortcut" && review.shortcutId
      ? { shortcutId: review.shortcutId }
      : {}),
    targets: review.targets.map(({ source, ref, seen }) => ({
      source,
      ref,
      seen,
    })),
    ...(review.action === "message" ? { text } : {}),
    acknowledgeInterruption: confirmed && risks.includes("interruption"),
    confirmArchive: confirmed && archivesSession(review.action),
    confirmedRisks: confirmed ? risks : [],
    ...(locale ? { locale } : {}),
  };
}

const RESUME_KEYS: Record<ResumeJobT["status"], MessageKey> = {
  waiting: "resume.statusWaiting",
  dispatching: "resume.statusDispatching",
  sent: "resume.statusSent",
  cancelled: "resume.statusCancelled",
  superseded: "resume.statusSuperseded",
  expired: "resume.statusExpired",
  unknown_no_retry: "resume.statusUnknown",
};

export function resumeLabel(
  status: ResumeJobT["status"],
  lang: Language = "en",
): string {
  return t(lang, RESUME_KEYS[status]);
}

export const RESUME_LABEL: Record<ResumeJobT["status"], string> = {
  waiting: t("en", "resume.statusWaiting"),
  dispatching: t("en", "resume.statusDispatching"),
  sent: t("en", "resume.statusSent"),
  cancelled: t("en", "resume.statusCancelled"),
  superseded: t("en", "resume.statusSuperseded"),
  expired: t("en", "resume.statusExpired"),
  unknown_no_retry: t("en", "resume.statusUnknown"),
};

export function windowLabel(id: string, lang: Language = "en"): string {
  if (id === "five_hour") return t(lang, "resume.window5h");
  if (id === "weekly") return t(lang, "resume.windowWeekly");
  if (id.startsWith("weekly_model_"))
    return t(lang, "resume.windowWeeklyModel", {
      model: id.slice("weekly_model_".length),
    });
  return id;
}

/** "Session · waiting for quota · 5 h, weekly · checks in 2 h 10 min" */
export function resumeLine(
  job: ResumeJobT,
  nowMs: number,
  lang: Language = "en",
): string {
  const parts = [job.name, resumeLabel(job.status, lang)];
  if (job.status === "waiting") {
    if (job.blocking.length)
      parts.push(job.blocking.map((w) => windowLabel(w.id, lang)).join(", "));
    if (job.nextCheck !== null)
      parts.push(
        job.nextCheck <= nowMs
          ? t(lang, "resume.checking")
          : t(lang, "resume.checkIn", {
              duration: durationLabel((job.nextCheck - nowMs) / 1000, lang),
            }),
      );
  }
  return parts.join(" · ");
}

export function resumeDisabled(
  row: RowT,
  lang: Language = "en",
): string | null {
  if (row.source !== "paseo") return t(lang, "action.disabledTmux");
  if (row.host?.remote) return t(lang, "action.disabledRemote");
  if (row.state === "working") return t(lang, "action.disabledWorking");
  if (row.state === "waiting" && isPendingPermissionDetail(row.detail))
    return t(lang, "action.disabledPermission");
  return null;
}

/** Active jobs and an unconfirmed send stay visible outside the collapsed history. */
export function visibleResumeJobs(jobs: readonly ResumeJobT[]): ResumeJobT[] {
  return jobs.filter((job) =>
    ["waiting", "dispatching", "unknown_no_retry"].includes(job.status),
  );
}

/** Ordinary terminal results remain available for a day without crowding out active jobs. */
export function recentResumeHistory(
  jobs: readonly ResumeJobT[],
  nowMs: number,
): ResumeJobT[] {
  return jobs.filter(
    (job) =>
      !["waiting", "dispatching", "unknown_no_retry"].includes(job.status) &&
      nowMs - job.updatedAt < 24 * 3600_000,
  );
}

export function shortSessionPath(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/$/, "") || "/";
  const home = normalized.replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, "~");
  if (home.length <= 34) return home;
  const parts = home.split("/").filter(Boolean);
  const tail = parts.slice(-2).join("/");
  return `…/${tail.length <= 31 ? tail : parts.at(-1)}`;
}

export function modelBadgeLabel(model: string): string {
  const claude = /^claude-(opus|sonnet|haiku)-(\d+)-(\d+)$/.exec(model);
  if (claude)
    return `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}.${claude[3]}`;
  return model
    .replace(/^gpt-/i, "GPT-")
    .replace(
      /-(sol|terra|luna|astra)$/i,
      (_, name: string) => ` ${name[0].toUpperCase()}${name.slice(1)}`,
    );
}

export function quotaHarness(sourceId: string): string | null {
  if (["claude", "codex", "antigravity"].includes(sourceId)) return sourceId;
  if (
    sourceId === "opencode" ||
    sourceId.startsWith("opencode-") ||
    sourceId === "abliteration-ai"
  )
    return "opencode";
  return null;
}

export function formatBalanceAmount(
  amount: number,
  unit: string,
  lang: Language = "en",
): string {
  const locale = lang === "es" ? "es-ES" : "en-US";
  if (unit === "usd") {
    return `$${amount.toLocaleString(locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: amount > 0 && amount < 0.01 ? 4 : 2,
    })}`;
  }
  if (unit === "tokens") return `${formatTokens(amount)} tokens`;
  if (unit === "credits") {
    return `${amount.toLocaleString(locale, {
      maximumFractionDigits: 2,
    })} ${t(lang, "quota.unitCredits")}`;
  }
  if (unit === "requests") {
    return `${amount.toLocaleString(locale, {
      maximumFractionDigits: 0,
    })} ${t(lang, "quota.unitRequests")}`;
  }
  return `${amount.toLocaleString(locale, {
    maximumFractionDigits: 2,
  })} ${unit}`;
}

export function accountBalanceView(
  balance: AccountBalanceT,
  nowMs: number,
  lang: Language = "en",
) {
  const resetMs = balance.resetsAt ? Date.parse(balance.resetsAt) : NaN;
  const expired = Number.isFinite(resetMs) && resetMs <= nowMs;
  const used =
    typeof balance.used === "number" && Number.isFinite(balance.used)
      ? balance.used
      : null;
  const remaining =
    typeof balance.remaining === "number" && Number.isFinite(balance.remaining)
      ? balance.remaining
      : null;
  const limit =
    typeof balance.limit === "number" &&
    Number.isFinite(balance.limit) &&
    balance.limit > 0
      ? balance.limit
      : null;
  const rawLabel = balance.label.trim();
  const label =
    rawLabel.toLowerCase() === "credits"
      ? t(lang, "quota.balanceCredits")
      : rawLabel || balance.id;
  const locale = lang === "es" ? "es-ES" : "en-US";
  const effectiveRemaining =
    remaining ?? (used !== null && limit !== null ? Math.max(0, limit - used) : null);
  let value: string;
  if (expired) {
    value = t(lang, "quota.windowResetPending");
  } else if (used !== null && limit !== null && effectiveRemaining !== null) {
    value = t(lang, "quota.balanceUsedOfLimit", {
      used: formatBalanceAmount(used, balance.unit, lang),
      limit: formatBalanceAmount(limit, balance.unit, lang),
      remaining: formatBalanceAmount(effectiveRemaining, balance.unit, lang),
    });
  } else if (used !== null && remaining !== null) {
    value = t(lang, "quota.balanceUsedAndLeft", {
      used: formatBalanceAmount(used, balance.unit, lang),
      remaining: formatBalanceAmount(remaining, balance.unit, lang),
    });
  } else if (remaining !== null) {
    value = t(lang, "quota.balanceLeftOnly", {
      remaining: formatBalanceAmount(remaining, balance.unit, lang),
    });
  } else if (used !== null) {
    value = t(lang, "quota.balanceUsedOnly", {
      used: formatBalanceAmount(used, balance.unit, lang),
    });
  } else {
    value = t(lang, "quota.windowUnavailable");
  }
  const usedPct =
    !expired && used !== null && limit !== null ? (used / limit) * 100 : null;
  return {
    label,
    value,
    usedPct,
    tone: balance.tone ?? "default",
    reset:
      Number.isFinite(resetMs) && !expired
        ? t(lang, "quota.windowResetIn", {
            duration: durationLabel((resetMs - nowMs) / 1000, lang),
            date: new Date(resetMs).toLocaleString(locale, {
              day: "numeric",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
            }),
          })
        : null,
  };
}

const GENERIC_WINDOW_LABELS = new Set([
  "",
  "session",
  "5-hour",
  "5h",
  "5 horas",
  "weekly",
  "semanal",
  "monthly",
  "mensual",
  "rolling",
  "ventana móvil",
]);

const WINDOW_ID_KEYS: Record<string, MessageKey> = {
  five_hour: "quota.window5h",
  weekly: "quota.windowWeekly",
  monthly: "quota.windowMonthly",
  rolling: "quota.windowRolling",
};

export function accountWindowView(
  window: import("../shared/cockpit").AccountQuotaT["windows"][number],
  nowMs: number,
  lang: Language = "en",
) {
  const resetMs = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
  const expired = Number.isFinite(resetMs) && resetMs <= nowMs;
  const used =
    window.usedPct ??
    (window.remainingPct == null ? null : 100 - window.remainingPct);
  const remaining =
    window.remainingPct ?? (used == null ? null : Math.max(0, 100 - used));
  const rawLabel = window.label.trim();
  const label = rawLabel.startsWith("Weekly · ")
    ? t(lang, "quota.windowWeeklyPrefix", {
        name: rawLabel.slice("Weekly · ".length),
      })
    : GENERIC_WINDOW_LABELS.has(rawLabel.toLowerCase())
      ? WINDOW_ID_KEYS[window.id]
        ? t(lang, WINDOW_ID_KEYS[window.id])
        : rawLabel
      : rawLabel;
  const locale = lang === "es" ? "es-ES" : "en-US";
  return {
    label,
    used: expired ? null : used,
    value: expired
      ? t(lang, "quota.windowResetPending")
      : used == null
        ? t(lang, "quota.windowUnavailable")
        : t(lang, "quota.windowUsage", {
            used: Math.round(used),
            remaining: Math.round(remaining!),
          }),
    reset:
      Number.isFinite(resetMs) && !expired
        ? t(lang, "quota.windowResetIn", {
            duration: durationLabel((resetMs - nowMs) / 1000, lang),
            date: new Date(resetMs).toLocaleString(locale, {
              day: "numeric",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
            }),
          })
        : null,
  };
}

export interface HarnessActivityView {
  sessionsLine: string;
  modelsLine: string | null;
  lastActivityLine: string | null;
}

export function harnessActivityView(
  rows: readonly RowT[],
  harness: string,
  nowS: number,
  paseoStatus: SourceStatusT["status"] = "ok",
  lang: Language = "en",
): HarnessActivityView {
  const matching = rows.filter((r) => r.harness === harness);
  if (matching.length === 0) {
    return {
      sessionsLine:
        paseoStatus === "unknown"
          ? t(lang, "harness.activityNoPaseo")
          : t(lang, "harness.activityNone"),
      modelsLine: null,
      lastActivityLine: null,
    };
  }
  const counts: [RowState, MessageKey][] = [
    ["working", "harness.countWorking"],
    ["waiting", "harness.countWaiting"],
    ["blocked", "harness.countBlocked"],
    ["error", "harness.countError"],
    ["review", "harness.countReview"],
    ["idle", "harness.countIdle"],
    ["dead", "harness.countDead"],
  ];
  const breakdown = counts
    .map(([state, key]) => {
      const n = matching.filter((r) => r.state === state).length;
      return n > 0 ? `${n} ${t(lang, key)}` : null;
    })
    .filter((x): x is string => x !== null);
  const activeSubs = matching.reduce(
    (sum, r) => sum + (r.activeSubagents ?? 0),
    0,
  );
  const totalLabel =
    matching.length === 1
      ? t(lang, "harness.activityOne")
      : t(lang, "harness.activityMany", { n: matching.length });
  const parts = [
    breakdown.length > 0
      ? `${totalLabel} (${breakdown.join(" · ")})`
      : totalLabel,
  ];
  if (activeSubs > 0) {
    parts.push(
      activeSubs === 1
        ? t(lang, "harness.activitySubOne")
        : t(lang, "harness.activitySubMany", { n: activeSubs }),
    );
  }
  if (paseoStatus === "unknown") {
    parts.push(t(lang, "harness.activityPartial"));
  }
  const models = [
    ...new Set(
      matching
        .map((r) => (r.model ? modelBadgeLabel(r.model) : null))
        .filter((m): m is string => Boolean(m)),
    ),
  ];
  const maxContextPct = matching.reduce<number | null>((max, r) => {
    const pct = contextView(r, lang).percent;
    return pct !== null && (max === null || pct > max) ? pct : max;
  }, null);
  const metaParts: string[] = [];
  if (models.length > 0)
    metaParts.push(
      t(lang, "harness.activityModels", { models: models.join(", ") }),
    );
  if (maxContextPct !== null)
    metaParts.push(
      t(lang, "harness.activityMaxCtx", { pct: Math.round(maxContextPct) }),
    );
  const latest = matching.reduce<number | null>(
    (max, r) =>
      r.lastActivity !== null && (max === null || r.lastActivity > max)
        ? r.lastActivity
        : max,
    null,
  );
  const workingNow = matching.some((r) => r.state === "working");
  return {
    sessionsLine: parts.join(" · "),
    modelsLine: metaParts.length > 0 ? metaParts.join(" · ") : null,
    lastActivityLine: workingNow
      ? t(lang, "harness.activityNow")
      : latest !== null
        ? t(lang, "harness.activityAgo", {
            age: ageLabel(nowS - latest, lang),
          })
        : null,
  };
}
