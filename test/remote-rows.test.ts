import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import {
  DEFAULT_FILTERS,
  activeFilterChips,
  applySessionFilters,
  countActiveFilters,
  removeFilterChip,
} from "../client/filters";
import { actionDisabled, selectSessionRefs } from "../client/model";
import {
  buildRemoteRows,
  decodeGroups,
  encodeRemoteAgent,
  type RemoteAgent,
} from "../client/remote-rows";

const agent = (values: Partial<PluginAgentSnapshot>) =>
  ({
    hostId: "mini",
    workspaceId: "w",
    provider: "claude",
    status: "idle",
    backgroundWork: { count: 0 },
    requiresAttention: false,
    attentionReason: null,
    parentAgentId: null,
    title: "Task",
    cwd: "/tmp",
    model: "opus",
    currentModeId: null,
    thinkingOptionId: null,
    lastActivityAt: "2026-12-27T10:00:42Z",
    ...values,
  }) as PluginAgentSnapshot;

const build = (agents: PluginAgentSnapshot[]) =>
  buildRemoteRows(
    decodeGroups<RemoteAgent>(
      agents.map((a) => encodeRemoteAgent(a) as { title: string }),
    ),
    [{ id: "w", hostId: "mini", name: "main", project: "shop", branch: null }],
    new Map([["mini", "Mac mini"]]),
  );

test("remote sessions keep host, project and state, and fold subagents", () => {
  const rows = build([
    agent({ id: "root", attentionReason: "finished" }),
    agent({ id: "child", parentAgentId: "root", status: "running" }),
    agent({ id: "done", attentionReason: "finished" }),
    agent({ id: "ask", attentionReason: "permission" }),
    agent({ id: "bad", status: "error" }),
  ]);
  assert.deepEqual(
    rows.map((row) => [row.ref, row.state]),
    [
      ["root", "working"],
      ["done", "review"],
      ["ask", "waiting"],
      ["bad", "error"],
    ],
  );
  assert.equal(rows[0].subagents, 1);
  assert.equal(rows[0].project, "shop");
  assert.equal(rows[0].lastActivity! % 60, 0);
  assert.deepEqual(rows[0].host, { id: "mini", label: "Mac mini", remote: true });
});

test("remote sessions are never selectable or actionable", () => {
  const [row] = build([agent({ id: "a" })]);
  assert.deepEqual(selectSessionRefs([row], "all"), []);
  for (const action of ["message", "clear", "archive"] as const)
    assert.match(actionDisabled(row, action)!, /other hosts/);
});

test("host filter narrows rows and its chip shows the host label", () => {
  const [remote] = build([agent({ id: "a" })]);
  const local = {
    ...remote,
    ref: "b",
    host: { id: "srv", label: "primary-host", remote: false },
  };
  const filters = { ...DEFAULT_FILTERS, hosts: ["mini"] };
  assert.deepEqual(
    applySessionFilters([remote, local], filters, [], 0).rows.map((r) => r.ref),
    ["a"],
  );
  assert.deepEqual(
    applySessionFilters(
      [remote, local],
      { ...DEFAULT_FILTERS, query: "Mac mini" },
      [],
      0,
    ).rows.map((r) => r.ref),
    ["a"],
  );
  assert.deepEqual(
    applySessionFilters(
      [remote, local],
      { ...DEFAULT_FILTERS, query: "primary-host" },
      [],
      0,
    ).rows.map((r) => r.ref),
    ["b"],
  );
  assert.deepEqual(
    applySessionFilters(
      [remote, local],
      { ...DEFAULT_FILTERS, hosts: ["srv"] },
      ["a"],
      0,
    ).rows.map((r) => r.ref),
    ["b"],
  );
  assert.equal(countActiveFilters(filters), 1);
  const [chip] = activeFilterChips(filters, "en", [
    { id: "mini", label: "Mac mini" },
  ]);
  assert.equal(chip.label, "Mac mini");
  assert.deepEqual(removeFilterChip(filters, chip).hosts, []);
});
