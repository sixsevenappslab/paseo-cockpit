import assert from "node:assert/strict";
import { test } from "node:test";
import {
  actionDisabled,
  actionRequest,
  needsConfirmation,
  reviewRisks,
} from "../client/model";
import type { PreparationT, RowT } from "../shared/cockpit";
const row = (values: Partial<RowT> = {}): RowT => ({
  source: "paseo",
  ref: "a",
  name: "A",
  harness: "codex",
  model: null,
  project: "p",
  workspace: "w",
  state: "idle",
  detail: null,
  runningSince: null,
  lastActivity: null,
  subagents: 0,
  parentRef: null,
  idleDays: null,
  ...values,
});
const review = (values: Partial<PreparationT> = {}): PreparationT => ({
  reviewId: "review",
  action: "message",
  targets: [
    {
      source: "paseo",
      ref: "a",
      name: "A",
      status: "idle",
      seen: "seen",
      active: false,
      risks: [],
      children: [],
    },
  ],
  expiresAt: 60000,
  ...values,
});

test("idle messages need no redundant confirmation", () => {
  assert.equal(needsConfirmation(review()), false);
});
test("interruption, archive and batches always require review", () => {
  const r = review();
  r.targets[0].risks = ["interruption"];
  assert.equal(needsConfirmation(r), true);
  assert.equal(needsConfirmation(review({ action: "archive" })), true);
  const batch = review();
  batch.targets.push({ ...batch.targets[0], ref: "b" });
  assert.equal(needsConfirmation(batch), true);
});
test("no risk or archive consent is fabricated before confirmation", () => {
  const r = review({ action: "archive" });
  r.targets[0].risks = ["interruption", "subagents"];
  r.targets[0].active = true;
  const input = actionRequest(r, "", false);
  assert.deepEqual(input.confirmedRisks, []);
  assert.equal(input.acknowledgeInterruption, false);
  assert.equal(input.confirmArchive, false);
  const confirmed = actionRequest(r, "", true);
  assert.deepEqual(confirmed.confirmedRisks, ["interruption", "subagents"]);
  assert.equal(confirmed.acknowledgeInterruption, true);
  assert.equal(confirmed.confirmArchive, true);
});
test("risk consent is limited to current preparation and message text remains intact", () => {
  const r = review();
  const input = actionRequest(r, "  hello\nñ  ", false);
  assert.equal(input.text, "  hello\nñ  ");
  assert.deepEqual(input.targets, [
    { source: "paseo", ref: "a", seen: "seen" },
  ]);
  assert.equal(input.reviewId, r.reviewId);
  assert.equal(input.operationId, r.reviewId);
  assert.equal(
    actionRequest(
      review({ action: "shortcut", shortcutId: "handoff", shortcutLabel: "Handoff" }),
      "ignored",
      true,
    ).text,
    undefined,
  );
  assert.equal(
    actionRequest(
      review({ action: "shortcut", shortcutId: "handoff", shortcutLabel: "Handoff" }),
      "ignored",
      true,
    ).shortcutId,
    "handoff",
  );
});
test("disabled capabilities explain tmux, working continue and pending permission", () => {
  assert.match(
    actionDisabled(row({ source: "tmux" }), "archive")!,
    /read-only/,
  );
  assert.match(
    actionDisabled(row({ state: "working" }), "continue")!,
    /already running/,
  );
  assert.equal(actionDisabled(row({ state: "working" }), "message"), null);
  assert.match(
    actionDisabled(
      row({ state: "waiting", detail: "waiting for permission" }),
      "shortcut",
    )!,
    /permission/,
  );
  assert.match(
    actionDisabled(
      row({ state: "waiting", detail: "pide permiso" }),
      "shortcut",
      "es",
    )!,
    /permiso/,
  );
  assert.equal(
    actionDisabled(
      row({ state: "waiting", detail: "turn finished" }),
      "shortcut",
    ),
    null,
  );
  assert.equal(
    actionDisabled(
      row({ state: "waiting", detail: "waiting for permission" }),
      "archive",
    ),
    null,
  );
});
test("batch risks are deduplicated but never omitted", () => {
  const r = review();
  r.targets[0].risks = ["interruption"];
  r.targets.push({
    ...r.targets[0],
    ref: "b",
    risks: ["interruption", "subagents"],
  });
  assert.deepEqual(reviewRisks(r), ["interruption", "subagents"]);
});
