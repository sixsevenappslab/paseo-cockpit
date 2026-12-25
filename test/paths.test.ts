import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import {
  configDir,
  harnessRoot,
  stateDir,
  usageSnapshotScript,
} from "../server/paths";

test("harnessRoot is null by default and expands ~ when explicitly set", () => {
  const home = "/home/example";
  assert.equal(harnessRoot({}, home), null);
  assert.equal(harnessRoot({ COCKPIT_HARNESS_ROOT: "   " }, home), null);
  assert.equal(harnessRoot({ COCKPIT_HARNESS_ROOT: "~" }, home), home);
  assert.equal(
    harnessRoot({ COCKPIT_HARNESS_ROOT: "~/custom-harness" }, home),
    join(home, "custom-harness"),
  );
  assert.equal(
    harnessRoot({ COCKPIT_HARNESS_ROOT: "/opt/harness" }, home),
    "/opt/harness",
  );
});

test("usageSnapshotScript is null by default and expands ~ when explicitly set", () => {
  const home = "/home/example";
  assert.equal(usageSnapshotScript({}, home), null);
  assert.equal(usageSnapshotScript({ COCKPIT_USAGE_SCRIPT: "" }, home), null);
  assert.equal(usageSnapshotScript({ COCKPIT_USAGE_SCRIPT: "~" }, home), home);
  assert.equal(
    usageSnapshotScript({ COCKPIT_USAGE_SCRIPT: "~/bin/usage.py" }, home),
    join(home, "bin/usage.py"),
  );
  assert.equal(
    usageSnapshotScript({ COCKPIT_USAGE_SCRIPT: "/opt/usage.py" }, home),
    "/opt/usage.py",
  );
});

test("configDir and stateDir follow XDG defaults", () => {
  const home = "/home/example";
  assert.equal(configDir({}, home), join(home, ".config"));
  assert.equal(
    configDir({ XDG_CONFIG_HOME: "/xdg/config" }, home),
    "/xdg/config",
  );
  assert.equal(stateDir({}, home), join(home, ".local", "state", "paseo-cockpit"));
  assert.equal(
    stateDir({ XDG_STATE_HOME: "/xdg/state" }, home),
    join("/xdg/state", "paseo-cockpit"),
  );
});
