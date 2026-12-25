import { homedir } from "node:os";
import { join } from "node:path";

function expandHome(raw: string | undefined, home: string): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/")) return join(home, trimmed.slice(2));
  return trimmed;
}

/** `${XDG_STATE_HOME:-~/.local/state}/paseo-cockpit`. */
export function stateDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return join(
    env.XDG_STATE_HOME || join(home, ".local", "state"),
    "paseo-cockpit",
  );
}

/** `${XDG_CONFIG_HOME:-~/.config}`. */
export function configDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return env.XDG_CONFIG_HOME || join(home, ".config");
}

/** Optional unified harness config root (`COCKPIT_HARNESS_ROOT`); null uses standard user dirs. */
export function harnessRoot(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string | null {
  return expandHome(env.COCKPIT_HARNESS_ROOT, home);
}

/** Optional external usage snapshot generator script (`COCKPIT_USAGE_SCRIPT`). */
export function usageSnapshotScript(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string | null {
  return expandHome(env.COCKPIT_USAGE_SCRIPT, home);
}
