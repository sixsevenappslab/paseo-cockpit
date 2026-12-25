import assert from "node:assert/strict";
import { test } from "node:test";
import {
  nextSidebarViewMode,
  resolveSidebarHost,
  workspaceDisplayTitle,
  workspaceIndicatorColorKey,
  workspaceSubtitle,
} from "../client/sidebar-view-model";

test("nextSidebarViewMode toggles between cockpit and workspaces", () => {
  assert.equal(nextSidebarViewMode("cockpit"), "workspaces");
  assert.equal(nextSidebarViewMode("workspaces"), "cockpit");
});

test("resolveSidebarHost handles empty hosts, preferred matching, and online fallback", () => {
  assert.deepEqual(resolveSidebarHost([]), { id: "default", label: "Paseo" });
  assert.deepEqual(
    resolveSidebarHost([], { id: "srv-1", label: "Main Server" }),
    { id: "srv-1", label: "Main Server" },
  );

  // Preferred matching host in list wins even if offline, and refreshes label from live hosts
  assert.deepEqual(
    resolveSidebarHost(
      [
        { serverId: "srv-1", label: "Updated Server", status: "offline" },
        { serverId: "srv-2", label: "Secondary", status: "online" },
      ],
      { id: "srv-1", label: "Old Label" },
    ),
    { id: "srv-1", label: "Updated Server" },
  );

  // Stale/missing preferred host falls back to the first online host over an earlier offline one
  assert.deepEqual(
    resolveSidebarHost(
      [
        { serverId: "srv-off", label: "Offline Host", status: "offline" },
        { serverId: "srv-on", label: "Online Host", status: "online" },
      ],
      { id: "srv-gone", label: "Gone" },
    ),
    { id: "srv-on", label: "Online Host" },
  );

  // Without preferred or online hosts, falls back to the first known host
  assert.deepEqual(
    resolveSidebarHost([
      { serverId: "srv-off", label: "Offline Host", status: "offline" },
      { serverId: "srv-err", label: "Error Host", status: "error" },
    ]),
    { id: "srv-off", label: "Offline Host" },
  );
});

test("workspaceDisplayTitle prefers non-blank title and falls back to name", () => {
  assert.equal(
    workspaceDisplayTitle({ title: "  Custom Title  ", name: "wt-slug" }),
    "Custom Title",
  );
  assert.equal(
    workspaceDisplayTitle({ title: "   ", name: "wt-slug" }),
    "wt-slug",
  );
  assert.equal(
    workspaceDisplayTitle({ title: null, name: "wt-slug" }),
    "wt-slug",
  );
});

test("workspaceSubtitle joins non-empty branch and indicatorLabel", () => {
  assert.equal(
    workspaceSubtitle({ branch: "feat/x", indicatorLabel: "Running" }),
    "feat/x · Running",
  );
  assert.equal(
    workspaceSubtitle({ branch: "  main ", indicatorLabel: null }),
    "main",
  );
  assert.equal(
    workspaceSubtitle({ branch: "  ", indicatorLabel: " Done " }),
    "Done",
  );
  assert.equal(workspaceSubtitle({ branch: null, indicatorLabel: "" }), null);
});

test("workspaceIndicatorColorKey maps every indicator state to theme tokens", () => {
  assert.equal(workspaceIndicatorColorKey("needs_input"), "statusWarning");
  assert.equal(workspaceIndicatorColorKey("failed"), "statusDanger");
  assert.equal(workspaceIndicatorColorKey("running"), "statusSuccess");
  assert.equal(workspaceIndicatorColorKey("attention"), "accent");
  assert.equal(workspaceIndicatorColorKey("done"), "foregroundMuted");
});
