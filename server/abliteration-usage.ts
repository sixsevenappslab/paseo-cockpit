import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  UsageAccount,
  UsageReport,
  UsageScope,
  UsageSourceRegistration,
} from "@getpaseo/plugin/server/usage";
import {
  balanceToneFromRemaining,
  hashAccountKey,
  toneFromUsedPct,
  unavailable,
  usedPctOf,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";

export const ABLITERATION_SOURCE_ID = "abliteration-ai";
export const ABLITERATION_CREDITS_URL = "https://api.abliteration.ai/v1/credits";
const DEFAULT_TIMEOUT_MS = 5_000;

const ABLITERATION_ICON_PATH = "assets/abliteration.svg";

export const AbliterationUsageInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("opencode-auth"), path: z.string().min(1) }),
  z.object({ kind: z.literal("env"), varName: z.literal("ABLIT_KEY") }),
]);
export type AbliterationUsageInputT = z.infer<typeof AbliterationUsageInput>;

const AuthEntrySchema = z
  .object({
    key: z.string().optional(),
    token: z.string().optional(),
  })
  .passthrough();

const CreditsResponseSchema = z.object({
  data: z.object({
    total_credits: z.number().finite().nonnegative(),
    total_usage: z.number().finite().nonnegative(),
  }),
});

export function parseRetryAfter(
  headerValue: string | null,
  nowMs: number,
): string | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
    return new Date(nowMs + seconds * 1000).toISOString();
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isFinite(dateMs) || dateMs <= nowMs) return undefined;
  return new Date(dateMs).toISOString();
}

export function resolveOpenCodeAuthPath(
  env: Readonly<Record<string, string | undefined>>,
  fallbackHome?: string,
): string | null {
  const xdgDataHome = env.XDG_DATA_HOME?.trim();
  if (xdgDataHome) {
    return join(xdgDataHome, "opencode", "auth.json");
  }
  const baseHome =
    env.HOME?.trim() || env.USERPROFILE?.trim() || fallbackHome?.trim() || "";
  if (!baseHome) return null;
  return join(baseHome, ".local", "share", "opencode", "auth.json");
}

function readOpenCodeAbliterationKey(authPath: string): string | null {
  let raw: string;
  try {
    raw = readFileSync(authPath, "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const entry = AuthEntrySchema.safeParse(
    (parsed as Record<string, unknown>)[ABLITERATION_SOURCE_ID],
  );
  if (!entry.success) return null;
  const key = entry.data.key?.trim() || entry.data.token?.trim() || "";
  return key || null;
}

export interface AbliterationUsageOptions {
  env?: Readonly<Record<string, string | undefined>>;
  home?: string;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  timeoutMs?: number;
  creditsUrl?: string;
  isEnabled?: () => boolean | Promise<boolean>;
}

export function createAbliterationUsageSource(
  options: AbliterationUsageOptions = {},
): UsageSourceRegistration {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const nowMs = options.nowMs ?? Date.now;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const creditsUrl = options.creditsUrl ?? ABLITERATION_CREDITS_URL;
  const isEnabled = options.isEnabled ?? (() => true);

  return {
    id: ABLITERATION_SOURCE_ID,
    label: "abliteration.ai",
    icon: ABLITERATION_ICON_PATH,
    providers: ["opencode"],
    input: AbliterationUsageInput,
    cacheTtlMs: 300_000,

    async discover(scope: UsageScope): Promise<UsageAccount[]> {
      if (!(await isEnabled())) return [];

      if (scope.kind === "session") {
        if (scope.provider.split("/")[0] !== "opencode") return [];
        // Keep non-abliteration OpenCode sessions (e.g. opencode-go) mapped to a single quota report.
        if (
          scope.model !== undefined &&
          !scope.model.toLowerCase().startsWith("abliteration-ai/")
        ) {
          return [];
        }
        const authPath = resolveOpenCodeAuthPath(scope.env);
        if (authPath && readOpenCodeAbliterationKey(authPath)) {
          return [
            {
              key: hashAccountKey(`${ABLITERATION_SOURCE_ID}:opencode-auth:${authPath}`),
              harness: "OpenCode",
              provider: "opencode",
              input: { kind: "opencode-auth", path: authPath },
            },
          ];
        }
        const sessionEnvKey = scope.env.ABLIT_KEY?.trim() || null;
        const daemonEnvKey = env.ABLIT_KEY?.trim() || null;
        if (
          scope.model !== undefined &&
          sessionEnvKey &&
          daemonEnvKey &&
          sessionEnvKey === daemonEnvKey
        ) {
          return [
            {
              key: hashAccountKey(`${ABLITERATION_SOURCE_ID}:env:ABLIT_KEY`),
              label: "ABLIT_KEY",
              input: { kind: "env", varName: "ABLIT_KEY" },
            },
          ];
        }
        return [];
      }

      const accounts: UsageAccount[] = [];
      const authPath = resolveOpenCodeAuthPath(env, home);
      const authKey = authPath ? readOpenCodeAbliterationKey(authPath) : null;
      if (authPath && authKey) {
        accounts.push({
          key: hashAccountKey(`${ABLITERATION_SOURCE_ID}:opencode-auth:${authPath}`),
          harness: "OpenCode",
          provider: "opencode",
          input: { kind: "opencode-auth", path: authPath },
        });
      }

      const envKey = env.ABLIT_KEY?.trim() || null;
      if (envKey && envKey !== authKey) {
        accounts.push({
          key: hashAccountKey(`${ABLITERATION_SOURCE_ID}:env:ABLIT_KEY`),
          label: "ABLIT_KEY",
          input: { kind: "env", varName: "ABLIT_KEY" },
        });
      }

      return accounts;
    },

    async fetch(rawInput: unknown): Promise<UsageReport> {
      if (!(await isEnabled())) {
        return unavailable({
          kind: "no_quota",
          detail: "Disabled in Cockpit settings",
        });
      }

      const input = AbliterationUsageInput.parse(rawInput);
      const apiKey =
        input.kind === "opencode-auth"
          ? readOpenCodeAbliterationKey(input.path)
          : env[input.varName]?.trim() || null;

      if (!apiKey) {
        throw new Error(
          "Abliteration.ai credential not found in configured store.",
        );
      }

      let timedOut = false;
      const controller = new AbortController();
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      try {
        let response: Response;
        try {
          response = await fetchImpl(creditsUrl, {
            method: "GET",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              Accept: "application/json",
            },
            signal: controller.signal,
          });
        } catch (err) {
          const name = (err as { name?: string } | null)?.name;
          const isTimeout =
            timedOut || name === "TimeoutError" || name === "AbortError";
          return {
            status: "error",
            error: isTimeout
              ? "Timed out querying abliteration.ai"
              : "Could not reach abliteration.ai",
          };
        }

        if (response.status === 401 || response.status === 403) {
          return unavailable({
            kind: "rejected",
            status: response.status,
            ...(input.kind === "opencode-auth"
              ? { refreshedBy: "opencode" }
              : {}),
          });
        }

        if (response.status === 429 || response.status === 503) {
          const retryAt = parseRetryAfter(
            response.headers.get("retry-after"),
            nowMs(),
          );
          return {
            status: "error",
            error:
              response.status === 429
                ? "Rate limited by abliteration.ai"
                : "Credit balance temporarily unavailable",
            ...(retryAt ? { retryAt } : {}),
          };
        }

        if (!response.ok) {
          return {
            status: "error",
            error: `abliteration.ai returned HTTP ${response.status}`,
          };
        }

        let payload: unknown;
        try {
          payload = await response.json();
        } catch (err) {
          const name = (err as { name?: string } | null)?.name;
          const isTimeout =
            timedOut || name === "TimeoutError" || name === "AbortError";
          return {
            status: "error",
            error: isTimeout
              ? "Timed out querying abliteration.ai"
              : "Unexpected response from abliteration.ai",
          };
        }

        const parsed = CreditsResponseSchema.safeParse(payload);
        if (!parsed.success) {
          return {
            status: "error",
            error: "Unexpected response from abliteration.ai",
          };
        }

        const { total_credits: totalCredits, total_usage: totalUsage } =
          parsed.data.data;
        const limit = totalCredits > 0 ? totalCredits : null;
        const remaining = Math.max(0, totalCredits - totalUsage);
        const usedPct = usedPctOf(totalUsage, limit);
        const tone =
          limit !== null
            ? toneFromUsedPct(usedPct)
            : balanceToneFromRemaining(remaining);

        return {
          status: "available",
          windows: [],
          balances: [
            {
              id: "credits",
              label: "Credits",
              shortLabel: "",
              used: totalUsage,
              remaining,
              limit,
              unit: "usd",
              tone,
            },
          ],
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
