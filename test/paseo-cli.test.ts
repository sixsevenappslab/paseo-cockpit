import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultPaseoHome,
  paseoCliArgs,
  resolvePaseoCli,
} from "../server/paseo-cli";

test("defaultPaseoHome prefers PASEO_HOME and falls back to ~/.paseo", () => {
  assert.equal(defaultPaseoHome({}, "/home/tester"), "/home/tester/.paseo");
  assert.equal(
    defaultPaseoHome({ PASEO_HOME: "  /custom/paseo  " }, "/home/tester"),
    "/custom/paseo",
  );
});

test("resolvePaseoCli supports PASEO_CLI override, JS siblings, wrapper siblings, and PATH fallback", () => {
  assert.deepEqual(
    resolvePaseoCli({
      env: { PASEO_CLI: "/opt/bin/paseo-custom" },
      execPath: "/usr/bin/node",
      exists: () => false,
    }),
    { file: "/opt/bin/paseo-custom", prefixArgs: [] },
  );

  assert.deepEqual(
    resolvePaseoCli({
      env: {},
      execPath: "/nvm/bin/node",
      platform: "linux",
      exists: (p) => p === "/nvm/bin/paseo",
      realpath: () => "/nvm/lib/node_modules/@getpaseo/cli/dist/cli.js",
    }),
    { file: "/nvm/bin/node", prefixArgs: ["/nvm/bin/paseo"] },
  );

  assert.deepEqual(
    resolvePaseoCli({
      env: {},
      execPath: "/usr/local/bin/node",
      platform: "linux",
      exists: (p) => p === "/usr/local/bin/paseo",
      realpath: () => "/usr/local/bin/paseo",
    }),
    { file: "/usr/local/bin/paseo", prefixArgs: [] },
  );

  assert.deepEqual(
    resolvePaseoCli({
      env: {},
      execPath: "/usr/bin/node",
      platform: "linux",
      exists: () => false,
    }),
    { file: "paseo", prefixArgs: [] },
  );
});

test("paseoCliArgs combines prefixArgs, subcommand args, and optional --home", () => {
  assert.deepEqual(
    paseoCliArgs(
      { file: "/nvm/bin/node", prefixArgs: ["/nvm/bin/paseo"] },
      ["usage", "--json"],
      "/tmp/home with spaces",
    ),
    {
      file: "/nvm/bin/node",
      args: [
        "/nvm/bin/paseo",
        "usage",
        "--json",
        "--home",
        "/tmp/home with spaces",
      ],
    },
  );
  assert.deepEqual(
    paseoCliArgs({ file: "paseo", prefixArgs: [] }, ["usage", "--json"], ""),
    { file: "paseo", args: ["usage", "--json"] },
  );
});
