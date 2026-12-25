import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoReader } from "../server/sessions";
import type { ExecFileFn } from "../server/exec";

export const NOW_MS = Date.UTC(2026, 9, 23, 12, 0, 0);
export const NOW_S = NOW_MS / 1000;

export function tempDir(cleanups: (() => void)[]): string {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-test-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function agent(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    provider: "claude/claude-opus-5-5",
    model: "claude-opus-5-5",
    status: "idle",
    activeTurn: null,
    pendingPermissions: [],
    lastError: null,
    attentionReason: null,
    title: `agent ${id}`,
    labels: {},
    updatedAt: new Date(NOW_MS - 60_000).toISOString(),
    archivedAt: null,
    ...overrides,
  };
}

export function entry(
  id: string,
  overrides: Record<string, unknown> = {},
  project = { projectName: "proj", workspaceName: "main" },
) {
  return { agent: agent(id, overrides), project };
}

export function paseoWith(
  entries: unknown[],
  pageInfo: { hasMore: boolean } = { hasMore: false },
): PaseoReader {
  return { agents: { list: async () => ({ entries, pageInfo }) } };
}

export function paseoFailing(error: unknown): PaseoReader {
  return {
    agents: {
      list: async () => {
        throw error;
      },
    },
  };
}

export const paseoHanging: PaseoReader = {
  agents: { list: () => new Promise(() => {}) },
};

export function execReturning(stdout: string): ExecFileFn {
  return async () => ({ stdout });
}

export function execFailing(error: Record<string, unknown>): ExecFileFn {
  return async () => {
    throw Object.assign(new Error("exec failed"), error);
  };
}
