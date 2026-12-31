import { z } from "zod";
import type { RowT, SourceStatusT } from "../shared/cockpit";
import { t, type Language } from "../shared/i18n";
import type { createGitContext } from "./git-context";
import {
  detectReplyHint,
  githubRepository,
  type SessionDigestReader,
} from "./session-digest";
import { clip, PaseoTimeout, toEpoch, withTimeout } from "./timeout";

export const PASEO_TIMEOUT_MS = 6_000;
export const PARENT_LABEL = "paseo.parent-agent-id";
const PAGE_LIMIT = 200;
const GIT_BUDGET_MS = 1_500;

/**
 * Heuristic: Paseo has no quota field, only `lastError` free text. `quota` must stand
 * alone so that "quota.py not found" does not read as an exhausted plan.
 */
export const QUOTA_ERROR =
  /usage limit|rate.?limit|\bquota\b(?![.\w])|limit (reached|exceeded)|too many requests|\b429\b|(?:hit|reached) your (?:(?:session|weekly|monthly|usage) )?limit|insufficient_quota/i;

// Provider quota notices can arrive as normal assistant replies with an idle status.
const QUOTA_NOTICE =
  /^(?:you['’]ve (?:hit|reached) your (?:(?:session|weekly|monthly|usage) )?limit|you['’]re out of extra usage|individual quota reached|claude ai usage limit reached|usage limit (?:reached|exceeded))/i;

/** The slice of the Paseo SDK this module reads. Anything that writes is out of scope here. */
export interface PaseoReader {
  agents: {
    ref?(id: string): {
      timeline: {
        refetch(options: {
          direction: "tail";
          limit: number;
          projection: "projected";
        }): Promise<{ entries: unknown[] }>;
      };
    };
    list(options: { page: { limit: number } }): Promise<{
      entries: unknown[];
      pageInfo?: { hasMore?: boolean } | null;
    }>;
  };
}

const AgentIn = z.object({
  id: z.string().min(1),
  provider: z.string().nullish(),
  model: z.string().nullish(),
  lastUsage: z
    .object({
      contextWindowUsedTokens: z
        .number()
        .finite()
        .nonnegative()
        .nullish()
        .catch(null),
      contextWindowMaxTokens: z
        .number()
        .finite()
        .positive()
        .nullish()
        .catch(null),
    })
    .nullish()
    .catch(null),
  thinkingOptionId: z.string().nullish().catch(null),
  currentModeId: z.string().nullish().catch(null),
  cwd: z.string().nullish().catch(null),
  persistence: z
    .object({
      provider: z.string().nullish(),
      sessionId: z.string().nullish(),
    })
    .nullish()
    .catch(null),
  status: z.string().nullish(),
  activeTurn: z
    .object({ startedAt: z.union([z.string(), z.number()]).nullish() })
    .nullish(),
  pendingPermissions: z.array(z.unknown()).nullish(),
  lastError: z.string().nullish(),
  requiresAttention: z.boolean().nullish(),
  attentionReason: z.string().nullish(),
  title: z.string().nullish(),
  labels: z.record(z.string(), z.string()).nullish(),
  updatedAt: z.union([z.string(), z.number()]).nullish(),
  archivedAt: z.union([z.string(), z.number()]).nullish(),
});
const EntryIn = z.object({
  agent: AgentIn,
  project: z
    .object({
      projectName: z.string().nullish(),
      projectKey: z.string().nullish(),
      workspaceName: z.string().nullish(),
      checkout: z
        .object({ remoteUrl: z.string().nullish() })
        .nullish()
        .catch(null),
    })
    .nullish(),
});
type AgentT = z.infer<typeof AgentIn>;

export function createQuotaNoticeReader(defaultPaseo?: PaseoReader) {
  const cache = new Map<
    string,
    { revision: string; until: number; notice: string | null }
  >();
  return async (
    agent: AgentT,
    callPaseo?: PaseoReader,
  ): Promise<string | null> => {
    const paseo = callPaseo ?? defaultPaseo;
    if (!paseo?.agents.ref) return null;
    const revision = String(agent.updatedAt ?? "");
    const cached = cache.get(agent.id);
    if (cached?.revision === revision && cached.until > Date.now())
      return cached.notice;
    if (agent.status === "closed")
      return cached?.revision === revision ? cached.notice : null;
    try {
      const page = await withTimeout(
        paseo.agents.ref(agent.id).timeline.refetch({
          direction: "tail",
          limit: 8,
          projection: "projected",
        }),
        1000,
      );
      let notice: string | null = null;
      for (const raw of [...page.entries].reverse()) {
        const parsed = z
          .object({
            item: z.object({ type: z.string(), text: z.string().optional() }),
          })
          .safeParse(raw);
        if (!parsed.success) continue;
        const { item } = parsed.data;
        if (
          ![
            "assistant_message",
            "user_message",
            "tool_call",
            "reasoning",
            "error",
          ].includes(item.type)
        )
          continue;
        // Never search older replies past a later prompt, tool or successful answer.
        if (
          item.type === "assistant_message" &&
          item.text &&
          item.text.length <= 600 &&
          QUOTA_NOTICE.test(item.text.trim())
        )
          notice = item.text.trim();
        break;
      }
      if (cache.size >= PAGE_LIMIT) cache.delete(cache.keys().next().value!);
      cache.set(agent.id, { revision, until: Date.now() + 30_000, notice });
      return notice;
    } catch {
      return null;
    }
  };
}

export function paseoFailureReason(
  err: unknown,
  lang: Language = "en",
): string {
  if (err instanceof PaseoTimeout) return t(lang, "sessions.failTimeout");
  const message = String((err as Error)?.message ?? err);
  if (/\b401\b|unauthori[sz]ed|authenticat|password/i.test(message))
    return t(lang, "sessions.failAuth");
  if (
    /ECONNREFUSED|ENOTFOUND|ECONNRESET|not connected|connection|closed|socket/i.test(
      message,
    )
  )
    return t(lang, "sessions.failUnreachable");
  return t(lang, "sessions.failGeneric");
}

function deriveState(
  agent: AgentT,
  lang: Language,
): Pick<RowT, "state" | "detail"> {
  const lastError = clip(agent.lastError);
  const active = agent.status === "running" || agent.status === "initializing";
  // The daemon does not clear `attentionReason` when an agent recovers, so a stale "error" there
  // must not outvote a run that is under way.
  if (
    agent.status === "error" ||
    (agent.attentionReason === "error" && !active)
  ) {
    const blocked = QUOTA_ERROR.test(agent.lastError ?? "");
    return { state: blocked ? "blocked" : "error", detail: lastError };
  }
  if (
    (agent.pendingPermissions?.length ?? 0) > 0 ||
    agent.attentionReason === "permission"
  ) {
    return { state: "waiting", detail: t(lang, "sessions.pendingPermission") };
  }
  if (
    !active &&
    (agent.attentionReason === "finished" || agent.requiresAttention === true)
  ) {
    return { state: "review", detail: t(lang, "sessions.turnFinished") };
  }
  if (active) return { state: "working", detail: null };
  return { state: "idle", detail: null };
}

export interface SessionsResult {
  rows: RowT[];
  source: SourceStatusT;
}

export async function listPaseoRows(
  paseo: PaseoReader,
  options: {
    nowMs: number;
    timeoutMs?: number;
    quotaNotice?: ReturnType<typeof createQuotaNoticeReader>;
    summary?:
      | SessionDigestReader
      | ((agent: AgentT, paseo?: PaseoReader) => Promise<string | null>);
    repository?: (cwd: string) => Promise<string | null>;
    gitContext?: ReturnType<typeof createGitContext>;
    lang?: Language;
  },
): Promise<SessionsResult> {
  const lang = options.lang ?? "en";
  const nowS = options.nowMs / 1000;
  let result: Awaited<ReturnType<PaseoReader["agents"]["list"]>>;
  try {
    result = await withTimeout(
      paseo.agents.list({ page: { limit: PAGE_LIMIT } }),
      options.timeoutMs ?? PASEO_TIMEOUT_MS,
    );
  } catch (err) {
    return {
      rows: [],
      source: { status: "unknown", detail: paseoFailureReason(err, lang) },
    };
  }

  const agents: {
    agent: AgentT;
    project: z.infer<typeof EntryIn>["project"];
  }[] = [];
  let unreadable = 0;
  for (const raw of result.entries ?? []) {
    const parsed = EntryIn.safeParse(raw);
    if (!parsed.success) {
      unreadable += 1;
      continue;
    }
    const { agent, project } = parsed.data;
    if (agent.archivedAt) continue;
    agents.push({ agent, project });
  }

  const byId = new Map(agents.map((a) => [a.agent.id, a]));
  const parentOf = (agent: AgentT): string | null => {
    const parent = agent.labels?.[PARENT_LABEL]?.trim();
    return parent && parent !== agent.id ? parent : null;
  };
  const rootOf = (agent: AgentT): string | null => {
    const seen = new Set([agent.id]);
    let root: string | null = null;
    let next = parentOf(agent);
    while (next && byId.has(next)) {
      if (seen.has(next)) return null;
      seen.add(next);
      root = next;
      next = parentOf(byId.get(next)!.agent);
    }
    return root;
  };
  const childrenByRoot = new Map<string, typeof agents>();
  const topLevel: typeof agents = [];
  for (const entry of agents) {
    const root = rootOf(entry.agent);
    if (root) {
      const list = childrenByRoot.get(root) ?? [];
      list.push(entry);
      childrenByRoot.set(root, list);
    } else {
      topLevel.push(entry);
    }
  }

  const rows: RowT[] = await Promise.all(
    topLevel.map(async ({ agent, project }) => {
      const provider = agent.provider ?? "";
      const harness =
        (provider.includes("/") ? provider.split("/")[0] : provider) || "-";
      const managedChildren = childrenByRoot.get(agent.id) ?? [];
      const managedActive = managedChildren.filter((a) =>
        ["running", "initializing"].includes(a.agent.status ?? ""),
      ).length;
      const activeSubagents = managedActive > 0 ? managedActive : null;
      let { state, detail } = deriveState(agent, lang);
      if (
        (state === "idle" || state === "review") &&
        (activeSubagents ?? 0) > 0
      ) {
        state = "working";
        detail = null;
      } else if (
        (state === "idle" || state === "review") &&
        options.quotaNotice
      ) {
        const notice = await options.quotaNotice(agent, paseo);
        if (notice) {
          state = "blocked";
          detail = clip(notice);
        }
      }
      const childStarted = managedChildren
        .filter((a) =>
          ["running", "initializing"].includes(a.agent.status ?? ""),
        )
        .map((a) => toEpoch(a.agent.activeTurn?.startedAt))
        .filter((t): t is number => t !== null)
        .reduce<number | null>(
          (min, t) => (min === null || t < min ? t : min),
          null,
        );
      const started = toEpoch(agent.activeTurn?.startedAt) ?? childStarted;
      // Bounded like the digest: a slow `git`/`gh` warms the cache for the next poll.
      const git = options.gitContext
        ? await withTimeout(
            options.gitContext({
              cwd: agent.cwd ?? null,
              provider: agent.persistence?.provider ?? agent.provider ?? null,
              sessionId: agent.persistence?.sessionId ?? null,
            }),
            GIT_BUDGET_MS,
          ).catch(() => null)
        : null;
      const updated = toEpoch(agent.updatedAt);
      const summary = options.summary
        ? await options.summary(agent, paseo).catch(() => null)
        : null;
      const rawText =
        options.summary && "raw" in options.summary
          ? options.summary.raw(agent.id)
          : null;
      const replyHint =
        state === "idle" || state === "review"
          ? detectReplyHint(rawText, summary, lang)
          : null;
      return {
        source: "paseo",
        ref: agent.id,
        name: clip(agent.title, 80) ?? agent.id.slice(0, 8),
        summary,
        replyHint,
        githubRepo:
          git?.repo ??
          githubRepository(project?.checkout?.remoteUrl) ??
          (agent.cwd && options.repository
            ? await options.repository(agent.cwd).catch(() => null)
            : null),
        branch: git?.branch ?? null,
        pr: git?.pr ?? null,
        subagentsPartial: false,
        activeSubagents,
        harness,
        model: agent.model ?? null,
        context: {
          usedTokens: agent.lastUsage?.contextWindowUsedTokens ?? null,
          maxTokens: agent.lastUsage?.contextWindowMaxTokens ?? null,
        },
        thinking: agent.thinkingOptionId ?? null,
        mode: agent.currentModeId ?? null,
        cwd: agent.cwd ?? null,
        project: project?.projectName ?? null,
        projectKey: project?.projectKey ?? null,
        workspace: project?.workspaceName ?? null,
        state,
        detail,
        // A start time in the future (clock skew) would print a negative duration.
        runningSince:
          state === "working" && started !== null
            ? Math.min(started, nowS)
            : null,
        lastActivity: updated !== null ? Math.min(updated, nowS) : null,
        subagents: managedChildren.length,
        parentRef: parentOf(agent),
        idleDays: null,
      };
    }),
  );

  let source: SourceStatusT = { status: "ok" };
  if (result.pageInfo?.hasMore)
    source = { status: "unknown", detail: t(lang, "sessions.incompleteList") };
  else if (unreadable > 0)
    source = {
      status: "unknown",
      detail: t(lang, "sessions.unreadableEntries", { n: unreadable }),
    };
  return { rows, source };
}
