import { statSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LOGIN_CLIS, type LoginT } from "../shared/cockpit";
import { t, type Language } from "../shared/i18n";

// Login state comes from file metadata only (existence, size, mtime, mode bits): these
// files hold tokens and are never opened. "ok" means "exists and is not old", not
// "the server accepts it".

const DAY_S = 86_400;

interface Spec {
  cli: (typeof LOGIN_CLIS)[number];
  path: string[];
  /** days after which a file the CLI rewrites on renewal counts as stale; null = static key */
  maxAgeDays: number | null;
}

const SPECS: Spec[] = [
  { cli: "claude", path: [".claude", ".credentials.json"], maxAgeDays: 7 },
  // Codex rewrites its file on renewal, not on each use, so it ages longer than the others.
  { cli: "codex", path: [".codex", "auth.json"], maxAgeDays: 14 },
  {
    cli: "opencode",
    path: [".local", "share", "opencode", "auth.json"],
    maxAgeDays: null,
  },
  {
    cli: "antigravity",
    path: [".gemini", "antigravity-cli", "antigravity-oauth-token"],
    maxAgeDays: 7,
  },
];

export type StatFn = (path: string) => Stats;

function days(seconds: number): number {
  return Math.round((seconds / DAY_S) * 10) / 10;
}

export function checkLogins(options: {
  home?: string;
  nowMs: number;
  stat?: StatFn;
  lang?: Language;
}): LoginT[] {
  const home = options.home ?? homedir();
  const stat = options.stat ?? statSync;
  const lang = options.lang ?? "en";
  return SPECS.map((spec): LoginT => {
    const { cli } = spec;
    let st: Stats;
    try {
      st = stat(join(home, ...spec.path));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR")
        return {
          cli,
          status: "ausente",
          detail: t(lang, "login.noFile"),
          ageDays: null,
        };
      if (code === "EACCES")
        return {
          cli,
          status: "desconocido",
          detail: t(lang, "login.noPermission"),
          ageDays: null,
        };
      return {
        cli,
        status: "desconocido",
        detail: t(lang, "login.checkFailed"),
        ageDays: null,
      };
    }
    if (!st.isFile())
      return {
        cli,
        status: "ausente",
        detail: t(lang, "login.notFile"),
        ageDays: null,
      };
    if (st.size === 0)
      return {
        cli,
        status: "ausente",
        detail: t(lang, "login.empty"),
        ageDays: null,
      };
    if ((st.mode & 0o444) === 0)
      return {
        cli,
        status: "desconocido",
        detail: t(lang, "login.unreadable"),
        ageDays: null,
      };
    const ageS = Math.max(0, options.nowMs / 1000 - st.mtimeMs / 1000);
    if (spec.maxAgeDays === null) {
      return {
        cli,
        status: "ok",
        detail: t(lang, "login.staticKey"),
        ageDays: days(ageS),
      };
    }
    const stale = ageS > spec.maxAgeDays * DAY_S;
    return {
      cli,
      status: stale ? "caducado" : "ok",
      detail: t(lang, "login.refreshedDays", {
        days: days(ageS),
        max: spec.maxAgeDays,
      }),
      ageDays: days(ageS),
    };
  });
}
