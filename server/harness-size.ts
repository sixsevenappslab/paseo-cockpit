import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HarnessSizeT } from "../shared/cockpit";
import { t, type Language } from "../shared/i18n";
import { configDir } from "./paths";

// What each harness loads at start: instructions file size, skills and registered hooks
// (commands in its config, not script files). Supports standard user directories by default
// or a unified directory root when explicitly configured via COCKPIT_HARNESS_ROOT.

type Name = HarnessSizeT["harness"];

const UNIFIED_LAYOUT: Record<
  Name,
  { dir: string; instructions: string; hooksFile: string | null }
> = {
  claude: {
    dir: "claude",
    instructions: "CLAUDE.md",
    hooksFile: "settings.snapshot.json",
  },
  codex: { dir: "codex", instructions: "AGENTS.md", hooksFile: "hooks.json" },
  opencode: { dir: "opencode", instructions: "AGENTS.md", hooksFile: null },
  antigravity: {
    dir: "antigravity",
    instructions: "GEMINI.md",
    hooksFile: null,
  },
};

function standardLayout(
  home: string,
  xdgConfig: string,
): Record<
  Name,
  {
    base: string;
    instructions: string;
    hooksFile: string | null;
    allowMissingHooksKey: boolean;
  }
> {
  return {
    claude: {
      base: join(home, ".claude"),
      instructions: "CLAUDE.md",
      hooksFile: "settings.json",
      allowMissingHooksKey: true,
    },
    codex: {
      base: join(home, ".codex"),
      instructions: "AGENTS.md",
      hooksFile: "hooks.json",
      allowMissingHooksKey: false,
    },
    opencode: {
      base: join(xdgConfig, "opencode"),
      instructions: "AGENTS.md",
      hooksFile: null,
      allowMissingHooksKey: false,
    },
    antigravity: {
      base: join(home, ".gemini", "antigravity-cli"),
      instructions: "GEMINI.md",
      hooksFile: null,
      allowMissingHooksKey: false,
    },
  };
}

function isGenuinelyAbsent(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

/** True only when `path` and every existing parent segment are non-broken paths (missing, not unreadable/dangling). */
function isBaseGenuinelyAbsent(path: string): boolean {
  if (!isGenuinelyAbsent(path)) return false;
  let parent = path;
  for (;;) {
    const next = join(parent, "..");
    if (next === parent) return true;
    parent = next;
    try {
      const st = lstatSync(parent);
      if (st.isSymbolicLink()) {
        // Broken symlink parent or non-directory target means the base path cannot be proven absent.
        try {
          return statSync(parent).isDirectory();
        } catch {
          return false;
        }
      }
      return st.isDirectory();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      return false;
    }
  }
}

function countSkills(skillsDir: string): number {
  let count = 0;
  for (const entry of readdirSync(skillsDir)) {
    // existsSync follows symlinks, so a broken one does not count as a skill.
    if (existsSync(join(skillsDir, entry, "SKILL.md"))) count += 1;
  }
  return count;
}

function countHooks(
  file: string,
  rootIsHooks: boolean,
  allowMissingHooksKey = false,
): number {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  const root = (parsed ?? {}) as Record<string, unknown>;
  if (allowMissingHooksKey && !rootIsHooks && root.hooks === undefined)
    return 0;
  const hooks = rootIsHooks ? (root.hooks ?? root) : root.hooks;
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks))
    throw new Error("no hooks key");
  // Groups at the root with no event list at all is not a hooks file; counting it as 0 would be
  // a made-up number. An explicit empty `hooks` object is a real zero.
  if (
    root.hooks === undefined &&
    !Object.values(hooks as Record<string, unknown>).some(Array.isArray)
  )
    throw new Error("no hook groups");
  let total = 0;
  for (const groups of Object.values(hooks as Record<string, unknown>)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      const list = (group as { hooks?: unknown })?.hooks;
      if (Array.isArray(list)) total += list.length;
    }
  }
  return total;
}

export interface MeasureHarnessOptions {
  root?: string | null;
  home?: string;
  env?: NodeJS.ProcessEnv;
  lang?: Language;
}

export function measureHarness(
  input: string | MeasureHarnessOptions = {},
): HarnessSizeT[] {
  const options = typeof input === "string" ? { root: input } : input;
  const lang = options.lang ?? "en";
  const customRoot = options.root?.trim() || null;

  if (customRoot) {
    return (Object.keys(UNIFIED_LAYOUT) as Name[]).map(
      (harness): HarnessSizeT => {
        const layout = UNIFIED_LAYOUT[harness];
        const base = join(customRoot, layout.dir);
        const out: HarnessSizeT = {
          harness,
          status: "ok",
          instructionsFile: layout.instructions,
          instructionsBytes: null,
          skills: null,
          hooks: layout.hooksFile === null ? 0 : null,
          hooksSupported: layout.hooksFile !== null,
        };
        const problems: string[] = [];
        try {
          const instrStat = statSync(join(base, layout.instructions));
          if (!instrStat.isFile()) throw new Error("not a file");
          out.instructionsBytes = instrStat.size;
        } catch {
          problems.push(t(lang, "harness.missingInstructions"));
        }
        try {
          out.skills = countSkills(join(base, "skills"));
        } catch {
          problems.push(t(lang, "harness.skillsFailed"));
        }
        if (layout.hooksFile !== null) {
          let hooksPath = join(base, layout.hooksFile);
          let allowMissingHooksKey = false;
          if (harness === "claude" && isGenuinelyAbsent(hooksPath)) {
            hooksPath = join(base, "settings.json");
            allowMissingHooksKey = true;
          }
          try {
            out.hooks = countHooks(
              hooksPath,
              harness !== "claude",
              allowMissingHooksKey,
            );
          } catch {
            problems.push(t(lang, "harness.hooksFailed"));
          }
        }
        if (problems.length > 0) {
          out.status = "unknown";
          out.detail = problems.join("; ");
        }
        return out;
      },
    );
  }

  const home = options.home ?? homedir();
  const xdgConfig = configDir(options.env ?? process.env, home);
  const layouts = standardLayout(home, xdgConfig);

  return (Object.keys(layouts) as Name[]).map((harness): HarnessSizeT => {
    const layout = layouts[harness];
    try {
      const baseStat = statSync(layout.base);
      if (!baseStat.isDirectory()) {
        return {
          harness,
          status: "unknown",
          detail: t(lang, "harness.baseNotDir"),
          instructionsFile: layout.instructions,
          instructionsBytes: null,
          skills: null,
          hooks: layout.hooksFile === null ? 0 : null,
          hooksSupported: layout.hooksFile !== null,
        };
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (
        (code === "ENOENT" || code === "ENOTDIR") &&
        isBaseGenuinelyAbsent(layout.base)
      ) {
        return {
          harness,
          status: "absent",
          detail: t(lang, "harness.notInstalled"),
          instructionsFile: layout.instructions,
          instructionsBytes: null,
          skills: null,
          hooks: layout.hooksFile === null ? 0 : null,
          hooksSupported: layout.hooksFile !== null,
        };
      }
      return {
        harness,
        status: "unknown",
        detail:
          code === "EACCES"
            ? t(lang, "harness.baseNoPermission")
            : t(lang, "harness.baseAccessFailed"),
        instructionsFile: layout.instructions,
        instructionsBytes: null,
        skills: null,
        hooks: layout.hooksFile === null ? 0 : null,
        hooksSupported: layout.hooksFile !== null,
      };
    }

    const out: HarnessSizeT = {
      harness,
      status: "ok",
      instructionsFile: layout.instructions,
      instructionsBytes: null,
      skills: null,
      hooks: layout.hooksFile === null ? 0 : null,
      hooksSupported: layout.hooksFile !== null,
    };
    const problems: string[] = [];

    const instrPath = join(layout.base, layout.instructions);
    if (!isGenuinelyAbsent(instrPath)) {
      try {
        const instrStat = statSync(instrPath);
        if (!instrStat.isFile()) throw new Error("not a file");
        out.instructionsBytes = instrStat.size;
      } catch {
        problems.push(t(lang, "harness.missingInstructions"));
      }
    }

    const skillsPath = join(layout.base, "skills");
    if (isGenuinelyAbsent(skillsPath)) {
      out.skills = 0;
    } else {
      try {
        out.skills = countSkills(skillsPath);
      } catch {
        problems.push(t(lang, "harness.skillsFailed"));
      }
    }

    if (layout.hooksFile !== null) {
      const hooksPath = join(layout.base, layout.hooksFile);
      if (isGenuinelyAbsent(hooksPath)) {
        out.hooks = 0;
      } else {
        try {
          out.hooks = countHooks(
            hooksPath,
            harness !== "claude",
            layout.allowMissingHooksKey,
          );
        } catch {
          problems.push(t(lang, "harness.hooksFailed"));
        }
      }
    }

    if (problems.length > 0) {
      out.status = "unknown";
      out.detail = problems.join("; ");
    }
    return out;
  });
}
