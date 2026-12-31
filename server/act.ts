import type { PluginHandlerContext } from "@getpaseo/plugin/server";

type PaseoApi = PluginHandlerContext["paseo"];
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  ActInput,
  PrepareInput,
  archivesSession,
  type ActInputT,
  type ActionResultT,
  type ActionT,
  type PreparationT,
  type RiskT,
} from "../shared/cockpit";
import {
  effectiveContinuePrompt,
  resolveLanguage,
  t,
  type Language,
} from "../shared/i18n";
import {
  DEFAULT_COCKPIT_SETTINGS,
  type CockpitSettingsT,
} from "../shared/settings";
import { PARENT_LABEL } from "./sessions";

const Agent = z.object({
  id: z.string().min(1),
  title: z.string().nullish(),
  status: z.enum(["idle", "running", "initializing", "error", "closed"]),
  archivedAt: z.string().nullish(),
  activeTurn: z.object({ turnId: z.string().nullish() }).nullish(),
  pendingPermissions: z.array(z.unknown()),
  labels: z.record(z.string(), z.string()).nullish(),
  provider: z.string().nullish(),
  workspaceId: z.string().nullish(),
  model: z.string().nullish(),
  currentModeId: z.string().nullish(),
  thinkingOptionId: z.string().nullish(),
  options: z.record(z.string(), z.unknown()).nullish(),
  runtimeInfo: z
    .object({
      model: z.string().nullish(),
      modeId: z.string().nullish(),
      thinkingOptionId: z.string().nullish(),
    })
    .nullish(),
});
type Snapshot = z.infer<typeof Agent>;
const active = (agent: Snapshot) =>
  agent.status === "running" || agent.status === "initializing";
const name = (agent: Snapshot) => (agent.title || agent.id).slice(0, 160);
const settledStatus = (status: Snapshot["status"]) =>
  status === "closed" ? "idle" : status;
const fingerprint = (agent: Snapshot, children: Snapshot[]) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        id: agent.id,
        parent: agent.labels?.[PARENT_LABEL] ?? null,
        status: settledStatus(agent.status),
        archivedAt: agent.archivedAt ?? null,
        turn: agent.activeTurn?.turnId ?? null,
        permissions: agent.pendingPermissions,
        children: children
          .map((c) => ({
            id: c.id,
            status: settledStatus(c.status),
            archivedAt: c.archivedAt ?? null,
            turn: c.activeTurn?.turnId ?? null,
            parent: c.labels?.[PARENT_LABEL] ?? null,
          }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      }),
    )
    .digest("hex");
// Harnesses only run a slash command when it is the whole prompt, so it is sent verbatim.
// Paths such as `/home/x` do not match.
const SLASH_COMMAND = /^\s*\/[\w:-]+(?:\s|$)/;
const CREATE_TIMEOUT_MS = 30000;
export class ActionFailure extends Error {}
const fail = (message: string): never => {
  throw new ActionFailure(message);
};

type ActionsPaseoApi = Pick<PaseoApi, "agents" | "workspaces">;

export function createActions(
  defaultPaseo?: ActionsPaseoApi,
  options: {
    now?: () => number;
    timeoutMs?: number;
    budgetMs?: number;
    getSettings?: () => CockpitSettingsT;
    locks?: Set<string>;
  } = {},
) {
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 6000;
  const getSettings = options.getSettings ?? (() => DEFAULT_COCKPIT_SETTINGS);
  const langOf = (locale?: string): Language =>
    resolveLanguage(getSettings().language, locale);
  const reviews = new Map<
    string,
    { preparation: PreparationT; used: boolean }
  >();
  const operations = new Map<
    string,
    { identity: string; started: number; pending: Promise<ActionResultT> }
  >();
  const locks = options.locks ?? new Set<string>();
  async function bounded<T>(
    promise: Promise<T>,
    deadline: number,
    limitMs = timeoutMs,
  ): Promise<T> {
    const remaining = Math.min(limitMs, deadline - now());
    if (remaining <= 0) {
      promise.catch(() => {});
      throw new Error("deadline");
    }
    promise.catch(() => {});
    let timer: ReturnType<typeof setTimeout>;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), remaining);
        }),
      ]);
    } finally {
      clearTimeout(timer!);
    }
  }
  async function snapshot(
    paseo: ActionsPaseoApi,
    ref: string,
    deadline: number,
    lang: Language,
    allowArchived = false,
  ) {
    let result;
    try {
      result = await bounded(paseo.agents.ref(ref).refresh(), deadline);
    } catch {
      return fail(t(lang, "act.errVerify"));
    }
    const parsed = Agent.safeParse(result?.agent);
    if (!parsed.success || parsed.data.id !== ref)
      return fail(t(lang, "act.errMissing"));
    const agent = parsed.data;
    if (!allowArchived && agent.archivedAt)
      return fail(t(lang, "act.errArchived"));
    return agent;
  }
  async function directory(
    paseo: ActionsPaseoApi,
    deadline: number,
    lang: Language,
  ) {
    const agents: Snapshot[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await bounded(
        paseo.agents.list({
          filter: { includeArchived: false },
          page: { limit: 200, ...(cursor ? { cursor } : {}) },
        }),
        deadline,
      );
      for (const entry of page.entries) {
        const parsed = Agent.safeParse(entry.agent);
        if (!parsed.success) return fail(t(lang, "act.errSubagents"));
        if (!parsed.data.archivedAt) agents.push(parsed.data);
      }
      if (
        !page.pageInfo ||
        (page.pageInfo.hasMore &&
          (!page.pageInfo.nextCursor || cursors.has(page.pageInfo.nextCursor)))
      )
        return fail(t(lang, "act.errDirectoryIncomplete"));
      cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor! : undefined;
      if (cursor) cursors.add(cursor);
      if (agents.length > 10000) return fail(t(lang, "act.errTooManySessions"));
    } while (cursor);
    return agents;
  }
  /** Same setup Paseo's own /clear keeps: workspace, model, mode, thinking and options. */
  function freshSession(
    paseo: ActionsPaseoApi,
    agent: Snapshot,
    lang: Language,
  ) {
    const rawProvider = agent.provider?.trim() ?? "";
    const slash = rawProvider.indexOf("/");
    const hasCompoundProvider = slash > 0 && slash < rawProvider.length - 1;
    const model = (agent.model ?? agent.runtimeInfo?.model)?.trim() || null;
    const providerModel = hasCompoundProvider
      ? rawProvider
      : rawProvider && model
        ? `${rawProvider}/${model}`
        : null;
    if (!providerModel || !agent.workspaceId)
      return fail(t(lang, "act.errClearSetup"));
    const modeId = agent.currentModeId ?? agent.runtimeInfo?.modeId;
    const thinkingOptionId =
      agent.thinkingOptionId ?? agent.runtimeInfo?.thinkingOptionId;
    const hasOptions =
      Boolean(agent.options) && Object.keys(agent.options!).length > 0;
    return paseo.workspaces.ref(agent.workspaceId).agents.create({
      config: {
        provider: providerModel,
        ...(modeId ? { modeId } : {}),
        ...(thinkingOptionId ? { thinkingOptionId } : {}),
        ...(hasOptions ? { options: agent.options as never } : {}),
      },
    });
  }
  function descendants(ref: string, all: Snapshot[]) {
    const ids = new Set([ref]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const agent of all)
        if (
          agent.labels?.[PARENT_LABEL] &&
          ids.has(agent.labels[PARENT_LABEL]) &&
          !ids.has(agent.id)
        ) {
          ids.add(agent.id);
          changed = true;
        }
    }
    return all.filter((agent) => agent.id !== ref && ids.has(agent.id));
  }
  async function inspect(
    paseo: ActionsPaseoApi,
    action: ActionT,
    targets: { ref: string }[],
    deadline: number,
    lang: Language,
  ): Promise<PreparationT["targets"]> {
    const all = archivesSession(action)
      ? await directory(paseo, deadline, lang)
      : [];
    const result: PreparationT["targets"] = [];
    for (const target of targets) {
      const agent = await snapshot(paseo, target.ref, deadline, lang);
      const children = archivesSession(action) ? descendants(agent.id, all) : [];
      if (!archivesSession(action) && agent.pendingPermissions.length)
        return fail(t(lang, "act.errPermission"));
      if ((action === "continue" || action === "ok") && active(agent))
        return fail(t(lang, "act.errAlreadyRunning"));
      const risks: RiskT[] = [];
      if (active(agent) || children.some(active)) risks.push("interruption");
      // Archive can also affect internal children that the public directory does not enumerate.
      if (archivesSession(action)) risks.push("subagents");
      result.push({
        source: "paseo",
        ref: agent.id,
        name: name(agent),
        status: agent.status,
        seen: fingerprint(agent, children),
        active: active(agent) || children.some(active),
        risks,
        children: children.map((child) => ({
          ref: child.id,
          name: name(child),
          status: child.status,
        })),
      });
    }
    return result;
  }
  function prune() {
    for (const [id, value] of reviews)
      if (value.preparation.expiresAt <= now()) reviews.delete(id);
    for (const [id, value] of operations)
      if (now() - value.started > 600000) operations.delete(id);
  }
  function resolveShortcut(shortcutId: string | undefined, lang: Language) {
    if (!shortcutId) return fail(t(lang, "act.errShortcutMissing"));
    const found = getSettings().customShortcuts.find(
      (item) => item.id === shortcutId,
    );
    if (!found) return fail(t(lang, "act.errShortcutMissing"));
    return found;
  }
  async function prepare(
    input: unknown,
    paseo: ActionsPaseoApi | undefined = defaultPaseo,
  ): Promise<PreparationT> {
    const request = PrepareInput.parse(input);
    const lang = langOf(request.locale);
    if (!paseo) return fail(t(lang, "act.errReviewFailed"));
    prune();
    if (reviews.size >= 100) return fail(t(lang, "act.errTooManyReviews"));
    const shortcut =
      request.action === "shortcut"
        ? resolveShortcut(request.shortcutId, lang)
        : undefined;
    let targets;
    try {
      targets = await inspect(
        paseo,
        request.action,
        request.targets,
        now() + (options.budgetMs ?? 60000),
        lang,
      );
    } catch (error) {
      if (error instanceof ActionFailure) throw error;
      return fail(t(lang, "act.errReviewFailed"));
    }
    const preparation: PreparationT = {
      reviewId: randomUUID(),
      action: request.action,
      ...(shortcut ? { shortcutId: shortcut.id, shortcutLabel: shortcut.label } : {}),
      targets,
      expiresAt: now() + 60000,
    };
    reviews.set(preparation.reviewId, { preparation, used: false });
    return preparation;
  }
  function compare(
    review: PreparationT,
    current: PreparationT["targets"],
    input: ActInputT,
    lang: Language,
  ) {
    if (
      review.action !== input.action ||
      review.shortcutId !== input.shortcutId ||
      review.targets.length !== input.targets.length
    )
      return fail(t(lang, "act.errMismatch"));
    for (let i = 0; i < current.length; i++) {
      const prior = review.targets[i],
        target = current[i],
        supplied = input.targets[i];
      if (
        prior.ref !== supplied.ref ||
        prior.seen !== supplied.seen ||
        prior.ref !== target.ref ||
        prior.seen !== target.seen
      )
        return fail(t(lang, "act.errChanged"));
      if (target.risks.some((risk) => !input.confirmedRisks.includes(risk)))
        return fail(t(lang, "act.errConfirmRisks"));
      if (target.active && !input.acknowledgeInterruption)
        return fail(t(lang, "act.errConfirmInterruption"));
    }
    if (archivesSession(input.action) && !input.confirmArchive)
      return fail(t(lang, "act.errConfirmArchive"));
  }
  async function execute(
    input: ActInputT,
    paseo: ActionsPaseoApi,
  ): Promise<ActionResultT> {
    const lang = langOf(input.locale);
    const entry = reviews.get(input.reviewId);
    if (!entry || entry.used || entry.preparation.expiresAt <= now())
      return fail(t(lang, "act.errReviewExpired"));
    const refs = [
      ...new Set(
        entry.preparation.targets.flatMap((target) => [
          target.ref,
          ...target.children.map((child) => child.ref),
        ]),
      ),
    ];
    if (refs.some((ref) => locks.has(ref)))
      return fail(t(lang, "act.errLocked"));
    refs.forEach((ref) => locks.add(ref));
    const result: ActionResultT = {
      operationId: input.operationId,
      results: [],
    };
    const deadline = now() + (options.budgetMs ?? 60000);
    const writes = new Set<Promise<unknown>>();
    function track<T>(promise: Promise<T>): Promise<T> {
      writes.add(promise);
      void promise.then(
        () => writes.delete(promise),
        () => writes.delete(promise),
      );
      return promise;
    }
    try {
      const fresh = await inspect(
        paseo,
        input.action,
        input.targets,
        deadline,
        lang,
      );
      compare(entry.preparation, fresh, input, lang);
      const shortcut =
        input.action === "shortcut"
          ? resolveShortcut(input.shortcutId, lang)
          : undefined;
      entry.used = true;
      // Archive ancestors first; never issue a second archive for a selected descendant.
      const ordered =
        archivesSession(input.action)
          ? [...fresh].sort((a, b) => b.children.length - a.children.length)
          : fresh;
      const covered = new Set<string>();
      let stopped = false;
      for (const target of ordered) {
        const record = { ref: target.ref, name: target.name };
        if (stopped) {
          result.results.push({
            ...record,
            status: "not_run",
            reason: t(lang, "act.notRunAfterError"),
          });
          continue;
        }
        if (covered.has(target.ref)) continue;
        if (now() >= deadline) {
          stopped = true;
          result.results.push({
            ...record,
            status: "not_run",
            reason: t(lang, "act.notRunTimeout"),
          });
          continue;
        }
        let observed = target;
        try {
          const check = await inspect(
            paseo,
            input.action,
            [target],
            deadline,
            lang,
          );
          compare(
            { ...entry.preparation, targets: [target] },
            check,
            {
              ...input,
              targets: input.targets.filter((item) => item.ref === target.ref),
            },
            lang,
          );
          observed = check[0];
        } catch {
          stopped = true;
          result.results.push({
            ...record,
            status: "rejected",
            reason: t(lang, "act.rejectedChanged"),
          });
          continue;
        }
        // Any rejection after dispatch may have had an effect. Do not assume safe retry.
        try {
          if (archivesSession(input.action)) {
            if (input.action === "clear") {
              // Open the replacement first: if it fails, the old session stays untouched.
              const agent = await snapshot(paseo, target.ref, deadline, lang);
              await bounded(
                track(freshSession(paseo, agent, lang)),
                deadline,
                CREATE_TIMEOUT_MS,
              );
            }
            await bounded(
              track(paseo.agents.ref(target.ref).archive()),
              deadline,
            );
            result.results.push({
              ...record,
              status: "archived",
              reason: t(
                lang,
                input.action === "clear" ? "act.cleared" : "act.archived",
              ),
            });
            for (const child of target.children) {
              covered.add(child.ref);
              try {
                const after = await snapshot(
                  paseo,
                  child.ref,
                  deadline,
                  lang,
                  true,
                );
                const status = after.archivedAt
                  ? "archived"
                  : after.labels?.[PARENT_LABEL]
                    ? "unknown"
                    : "detached";
                result.results.push({
                  ref: child.ref,
                  name: child.name,
                  status,
                  reason:
                    status === "archived"
                      ? t(lang, "act.childArchived")
                      : status === "detached"
                        ? t(lang, "act.childDetached")
                        : t(lang, "act.childUnknown"),
                });
                if (status === "unknown") stopped = true;
              } catch {
                stopped = true;
                result.results.push({
                  ref: child.ref,
                  name: child.name,
                  status: "unknown",
                  reason: t(lang, "act.childUnconfirmed"),
                });
              }
            }
          } else {
            const text =
              input.action === "message"
                ? input.text!
                : input.action === "continue"
                  ? effectiveContinuePrompt(getSettings(), lang)
                  : input.action === "ok"
                    ? "ok"
                    : shortcut!.prompt;
            const metadata: Record<string, unknown> = {
              source: "cockpit",
              session: { id: observed.ref, name: observed.name },
              observedStatus: observed.status,
              action: input.action,
              ...(shortcut ? { shortcutId: shortcut.id } : {}),
            };
            const prompt = SLASH_COMMAND.test(text)
              ? text.trim()
              : `${text}\n\n${t(lang, "act.contextHeader")}\n${JSON.stringify(metadata)}`;
            await bounded(
              track(
                paseo.agents
                  .ref(target.ref)
                  .send(prompt, { activeTurnBehavior: "steer" }),
              ),
              deadline,
            );
            result.results.push({
              ...record,
              status: "accepted",
              reason: t(lang, "act.accepted"),
            });
          }
        } catch (error) {
          stopped = true;
          const refused = error instanceof ActionFailure;
          result.results.push({
            ...record,
            status: refused ? "rejected" : "unknown",
            reason: refused ? error.message : t(lang, "act.unknown"),
          });
        }
      }
      return result;
    } finally {
      if (writes.size)
        void Promise.allSettled([...writes]).then(() =>
          refs.forEach((ref) => locks.delete(ref)),
        );
      else refs.forEach((ref) => locks.delete(ref));
    }
  }
  function act(
    input: unknown,
    paseo: ActionsPaseoApi | undefined = defaultPaseo,
  ): Promise<ActionResultT> {
    const request = ActInput.parse(input);
    const lang = langOf(request.locale);
    if (!paseo) return Promise.reject(new ActionFailure(t(lang, "act.errVerify")));
    prune();
    // Retain only a digest; never keep the message in the result cache.
    const identity = createHash("sha256")
      .update(JSON.stringify(request))
      .digest("hex");
    const previous = operations.get(request.operationId);
    if (previous) {
      if (previous.identity !== identity)
        return Promise.reject(new ActionFailure(t(lang, "act.errDuplicateOp")));
      return previous.pending;
    }
    if (operations.size >= 100)
      return Promise.reject(new ActionFailure(t(lang, "act.errTooManyOps")));
    const pending = execute(request, paseo);
    operations.set(request.operationId, { identity, started: now(), pending });
    return pending;
  }
  return { prepare, act };
}

export function createActionServices(
  options: { getSettings?: () => CockpitSettingsT } = {},
) {
  const locks = new Set<string>();
  const byApi = new WeakMap<object, ReturnType<typeof createActions>>();
  const byScope = new Map<string, ReturnType<typeof createActions>>();
  return (paseo: ActionsPaseoApi, scopeKey?: string) => {
    if (scopeKey) {
      let service = byScope.get(scopeKey);
      if (service) {
        // Refresh recency (LRU) so active accounts are not evicted first.
        byScope.delete(scopeKey);
        byScope.set(scopeKey, service);
      } else {
        if (byScope.size >= 100) byScope.delete(byScope.keys().next().value!);
        service = createActions(undefined, {
          getSettings: options.getSettings,
          locks,
        });
        byScope.set(scopeKey, service);
      }
      return {
        prepare: (input: unknown) => service.prepare(input, paseo),
        act: (input: unknown) => service.act(input, paseo),
      };
    }
    let service = byApi.get(paseo);
    if (!service) {
      service = createActions(paseo, {
        getSettings: options.getSettings,
        locks,
      });
      byApi.set(paseo, service);
    }
    return service;
  };
}

