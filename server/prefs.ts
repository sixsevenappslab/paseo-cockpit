import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  Prefs,
  type PrefsT,
  type SectionKeyT,
  type SurfaceT,
} from "../shared/cockpit";

const EMPTY: PrefsT = { collapsed: { screen: [], sidebar: [] } };

/**
 * Per-surface folded session groups, kept on the host so they survive app restarts and are
 * the same on every device. A change is a delta applied with no await between read and write,
 * so the screen and the sidebar (or two devices) never undo each other.
 */
export function createPrefsStore(options: { dir: string }) {
  const file = join(options.dir, "prefs.json");
  let current: PrefsT | null = null;
  let loading: Promise<void> | null = null;
  let writing: Promise<unknown> = Promise.resolve();

  async function load() {
    try {
      const parsed = Prefs.safeParse(JSON.parse(await readFile(file, "utf8")));
      current = parsed.success ? parsed.data : EMPTY;
    } catch {
      current = EMPTY;
    }
  }

  async function get(): Promise<PrefsT> {
    if (!current) await (loading ??= load());
    return current!;
  }

  async function set(
    surface: SurfaceT,
    section: SectionKeyT,
    collapsed: boolean,
  ): Promise<PrefsT> {
    await get();
    // Read after the await: a concurrent set may have replaced `current` meanwhile.
    const prev = current!;
    const rest = prev.collapsed[surface].filter((key) => key !== section);
    current = {
      collapsed: {
        ...prev.collapsed,
        [surface]: collapsed ? [...rest, section] : rest,
      },
    };
    const data = JSON.stringify(current);
    writing = writing
      .catch(() => {})
      .then(async () => {
        await mkdir(options.dir, { recursive: true, mode: 0o700 });
        const tmp = `${file}.tmp`;
        await writeFile(tmp, data, { mode: 0o600 });
        await rename(tmp, file);
      });
    await writing;
    return current;
  }

  return { get, set };
}
