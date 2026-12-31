import { homedir } from "node:os";
import type { OverviewT, SourceStatusT } from "../shared/cockpit";
import { t, type Language } from "../shared/i18n";
import {
  DEFAULT_COCKPIT_SETTINGS,
  type CockpitSettingsT,
} from "../shared/settings";
import { measureHarness } from "./harness-size";
import { checkLogins } from "./logins";
import { harnessRoot, stateDir, usageSnapshotScript } from "./paths";
import { createGitContext } from "./git-context";
import { createGitHubRepository } from "./github-repository";
import { createSessionBrief, type BriefLanguage } from "./session-brief";
import { createSessionDigest } from "./session-digest";
import { createAccountQuotas } from "./account-quotas";
import { defaultPaseoHome } from "./paseo-cli";
import {
  createQuotaNoticeReader,
  listPaseoRows,
  type PaseoReader,
} from "./sessions";
import type { ExecFileFn } from "./exec";
import {
  createRefresher,
  disabledUsage,
  readUsage,
  type Refresher,
} from "./usage";

export interface OverviewDeps {
  /** Long-lived plugin client (Paseo 0.23+ `server.paseo`) or fallback test client. */
  paseo?: PaseoReader;
  env?: NodeJS.ProcessEnv;
  home?: string;
  nowMs?: () => number;
  execFile?: ExecFileFn;
  refresher?: Refresher;
  usageScript?: string | null;
  paseoTimeoutMs?: number;
  log?: (line: string) => void;
  accountQuotas?: ReturnType<typeof createAccountQuotas>;
  brief?: ReturnType<typeof createSessionBrief>;
  aiBriefsEnabled?: boolean | (() => boolean);
  language?: BriefLanguage | (() => BriefLanguage);
  readClaudeTranscripts?: boolean | (() => boolean);
  queryGitHubPr?: boolean | (() => boolean);
  getSettings?: () => CockpitSettingsT;
  getLanguage?: (locale?: string) => Language;
}

const failed = (detail: string): SourceStatusT => ({
  status: "unknown",
  detail,
});

/** Assembles the screen's data. Every source fails alone: its status says why, the rest keep going. */
export function createOverview(
  deps: OverviewDeps,
): (options?: { locale?: string; paseo?: PaseoReader }) => Promise<OverviewT> {
  const env = deps.env ?? process.env;
  const home = deps.home ?? homedir();
  const now = deps.nowMs ?? Date.now;
  const getSettings = deps.getSettings ?? (() => DEFAULT_COCKPIT_SETTINGS);
  let activeLang: Language =
    typeof deps.language === "function"
      ? deps.language()
      : (deps.language ?? "en");
  const resolveLang = (locale?: string): Language => {
    if (deps.getLanguage) return deps.getLanguage(locale);
    if (typeof deps.language === "function") return deps.language();
    return deps.language ?? "en";
  };

  const repository = createGitHubRepository({
    execFile: deps.execFile,
    nowMs: now,
  });
  const gitContext = createGitContext({
    execFile: deps.execFile,
    nowMs: now,
    readClaudeTranscripts:
      deps.readClaudeTranscripts ?? (() => getSettings().readClaudeTranscripts),
    queryGitHubPr: deps.queryGitHubPr ?? (() => getSettings().queryGitHubPr),
  });
  const summary = createSessionDigest(deps.paseo, {
    brief:
      deps.brief ??
      createSessionBrief({
        dir: stateDir(env, home),
        execFile: deps.execFile,
        log: deps.log,
        enabled: deps.aiBriefsEnabled ?? (() => getSettings().aiBriefsEnabled),
        language: () => activeLang,
      }),
  });
  const quotaNotice = createQuotaNoticeReader(deps.paseo);
  const dir = stateDir(env, home);
  const root = harnessRoot(env, home);
  const script =
    deps.usageScript !== undefined
      ? deps.usageScript
      : usageSnapshotScript(env, home);
  const paseoHome = defaultPaseoHome(env, home);
  const accountQuotas =
    deps.accountQuotas ??
    createAccountQuotas({
      paseoHome,
      execFile: deps.execFile,
      nowMs: now,
      getLanguage: () => activeLang,
      cacheKey: () => String(getSettings().abliterationUsageEnabled),
    });
  const refresher: Refresher | null =
    deps.refresher ??
    (script
      ? createRefresher({
          dir,
          script,
          env,
          execFile: deps.execFile,
          log: deps.log,
          getLanguage: () => activeLang,
        })
      : null);

  return async (options = {}) => {
    const lang = resolveLang(options.locale);
    activeLang = lang;
    const settings = getSettings();
    const nowMs = now();
    let usage = disabledUsage();
    let quotaSource = usage.source;
    let refreshing = false;
    const usageActive =
      refresher !== null &&
      (deps.refresher !== undefined ||
        (script !== null && settings.usageSnapshotEnabled));
    if (usageActive) {
      usage = readUsage({ dir, nowMs, lang });
      // Fire and forget: the next poll finds the new file. The reply never waits for the script.
      refresher.maybeStart(usage);
      refreshing = refresher.isRunning();
      const failure = refresher.lastFailure();
      quotaSource = usage.source;
      if (failure) {
        // Fresh-looking numbers must not hide that the refresh keeps failing.
        quotaSource =
          usage.source.status === "unknown"
            ? {
                ...usage.source,
                detail: `${usage.source.detail ?? t(lang, "usage.noData")}; ${failure}`,
              }
            : { ...usage.source, detail: failure };
      }
    }

    const callPaseo = options.paseo ?? deps.paseo;
    const [paseo, logins, harness, accounts] = await Promise.allSettled([
      callPaseo
        ? listPaseoRows(callPaseo, {
            nowMs,
            timeoutMs: deps.paseoTimeoutMs,
            quotaNotice,
            summary,
            repository,
            gitContext,
            lang,
          })
        : Promise.resolve({
            rows: [],
            source: failed(t(lang, "sessions.failGeneric")),
          }),
      Promise.resolve().then(() => checkLogins({ home, nowMs, lang })),
      Promise.resolve().then(() => measureHarness({ root, home, env, lang })),
      Promise.resolve().then(accountQuotas),
    ]);

    const sessions =
      paseo.status === "fulfilled"
        ? paseo.value
        : { rows: [], source: failed(t(lang, "common.internalError")) };
    const loginRows = logins.status === "fulfilled" ? logins.value : null;
    const harnessRows = harness.status === "fulfilled" ? harness.value : null;
    const harnessProblem = harnessRows?.find((h) => h.status === "unknown");

    return {
      generatedAt: Math.floor(nowMs / 1000),
      rows: sessions.rows,
      sources: {
        paseo: sessions.source,
        quota: quotaSource,
        logins: loginRows
          ? { status: "ok" }
          : failed(t(lang, "common.internalError")),
        harness: !harnessRows
          ? failed(t(lang, "common.internalError"))
          : harnessProblem
            ? failed(harnessProblem.detail ?? t(lang, "common.incomplete"))
            : { status: "ok" },
      },
      quota: usage.quota,
      accountQuotas:
        accounts.status === "fulfilled"
          ? accounts.value
          : {
              status: "unknown",
              detail: t(lang, "quota.sourceUnavailable"),
              reports: [],
            },
      logins: loginRows,
      harness: harnessRows,
      refreshing,
      usageScriptConfigured: script !== null,
    };
  };
}
