import { z } from "zod";
import { AccountQuota, type AccountQuotasT } from "../shared/cockpit";
import { t, type Language } from "../shared/i18n";
import { realExecFile, type ExecFileFn } from "./exec";
import {
  paseoCliArgs,
  resolvePaseoCli,
  type PaseoCliCommand,
} from "./paseo-cli";

const Entry = z.object({
  id: z.string(),
  sourceId: z.string(),
  sourceLabel: z.string(),
  account: z.object({ label: z.string().optional() }).optional(),
  fetchedAt: z.string(),
  refresh: z.enum(["manual", "automatic"]).optional(),
  report: z.object({
    status: z.enum(["available", "unavailable", "error", "not_fetched"]),
    planLabel: z.string().optional(),
    windows: AccountQuota.shape.windows.optional(),
    balances: AccountQuota.shape.balances.optional(),
  }),
});

// The CLI queries the selected daemon's existing usage sources. No login stores are read here.
export function createAccountQuotas(options: {
  paseoHome: string;
  execFile?: ExecFileFn;
  nowMs?: () => number;
  cli?: PaseoCliCommand;
  getLanguage?: () => Language;
  cacheKey?: () => string;
}): () => Promise<AccountQuotasT> {
  const run = options.execFile ?? realExecFile;
  const now = options.nowMs ?? Date.now;
  const cli = options.cli ?? resolvePaseoCli();
  const lang = options.getLanguage ?? (() => "en" as Language);
  let cached: AccountQuotasT | null = null;
  let cachedKey = "";
  let expiresAt = 0;
  let pending: Promise<AccountQuotasT> | null = null;
  let pendingKey = "";
  return () => {
    const key = options.cacheKey?.() ?? "";
    if (pending && pendingKey === key) return pending;
    if (cached && cachedKey === key && now() < expiresAt)
      return Promise.resolve(cached);
    pendingKey = key;
    const current = (async (): Promise<AccountQuotasT> => {
      try {
        const command = paseoCliArgs(cli, ["usage", "--json"], options.paseoHome);
        const { stdout } = await run(command.file, command.args, {
          timeout: 8000,
          maxBuffer: 2 * 1024 * 1024,
        });
        const raw = z.array(z.unknown()).parse(JSON.parse(stdout));
        const reports = raw.flatMap((value) => {
          const parsed = Entry.safeParse(value);
          if (!parsed.success) return [];
          const e = parsed.data;
          const balances =
            e.report.status === "available" ? (e.report.balances ?? []) : [];
          return [
            {
              id: e.id,
              sourceId: e.sourceId,
              sourceLabel: e.sourceLabel,
              accountLabel: e.account?.label ?? null,
              fetchedAt: e.fetchedAt,
              ...(e.refresh ? { refresh: e.refresh } : {}),
              status: e.report.status,
              planLabel: e.report.planLabel ?? null,
              windows:
                e.report.status === "available" ? (e.report.windows ?? []) : [],
              ...(balances.length > 0 ? { balances } : {}),
            },
          ];
        });
        const invalid = reports.length !== raw.length;
        return {
          status: invalid ? "unknown" : "ok",
          detail: invalid ? t(lang(), "quota.sourcePartial") : null,
          reports,
        };
      } catch {
        return {
          status: "unknown",
          detail: t(lang(), "quota.sourceFailed"),
          reports: [],
        };
      }
    })()
      .then((result) => {
        if (pending === current && pendingKey === key) {
          cached = result;
          cachedKey = key;
          expiresAt = now() + (result.status === "ok" ? 300_000 : 60_000);
        }
        return result;
      })
      .finally(() => {
        if (pending === current) pending = null;
      });
    pending = current;
    return current;
  };
}
