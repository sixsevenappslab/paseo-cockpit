import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface PaseoCliCommand {
  file: string;
  prefixArgs: string[];
}

export function defaultPaseoHome(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return env.PASEO_HOME?.trim() || join(home, ".paseo");
}

function isJsEntry(path: string): boolean {
  return /\.(?:js|mjs|cjs)$/i.test(path);
}

/**
 * Resolves the `paseo` CLI command without assuming it lives beside `process.execPath`.
 * Prefers `PASEO_CLI`, then a sibling binary/JS entry next to Node, then `PATH`.
 */
export function resolvePaseoCli(
  options: {
    execPath?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    exists?: (path: string) => boolean;
    realpath?: (path: string) => string;
  } = {},
): PaseoCliCommand {
  const env = options.env ?? process.env;
  const override = env.PASEO_CLI?.trim();
  if (override) return { file: override, prefixArgs: [] };

  const execPath = options.execPath ?? process.execPath;
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  const realpath = options.realpath ?? realpathSync;

  const sibling = join(
    dirname(execPath),
    platform === "win32" ? "paseo.cmd" : "paseo",
  );
  if (exists(sibling)) {
    let target = sibling;
    try {
      target = realpath(sibling);
    } catch {
      target = sibling;
    }
    if (isJsEntry(target)) {
      return { file: execPath, prefixArgs: [sibling] };
    }
    return { file: sibling, prefixArgs: [] };
  }

  return { file: "paseo", prefixArgs: [] };
}

/** Builds executable + argv for a `paseo` subcommand, appending `--home` when provided. */
export function paseoCliArgs(
  command: PaseoCliCommand,
  subcommandArgs: string[],
  paseoHome?: string | null,
): { file: string; args: string[] } {
  const home = paseoHome?.trim();
  return {
    file: command.file,
    args: [
      ...command.prefixArgs,
      ...subcommandArgs,
      ...(home ? ["--home", home] : []),
    ],
  };
}
