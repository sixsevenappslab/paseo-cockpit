import assert from "node:assert/strict";
import { test } from "node:test";
import { realExecFile } from "../server/exec";

test("a child that exits without reading stdin never raises an uncaught EPIPE", async () => {
  const uncaught: unknown[] = [];
  const onUncaught = (err: unknown) => uncaught.push(err);
  process.on("uncaughtException", onUncaught);
  try {
    const big = "x".repeat(200_000);
    await Promise.all(
      Array.from({ length: 40 }, () =>
        realExecFile("sh", ["-c", "exit 1"], {
          timeout: 5000,
          maxBuffer: 1024,
          input: big,
        }).catch(() => null),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    process.off("uncaughtException", onUncaught);
  }
  assert.deepEqual(uncaught, []);
});

test("input reaches the child by stdin", async () => {
  const { stdout } = await realExecFile("cat", [], {
    timeout: 5000,
    maxBuffer: 1024,
    input: "hola",
  });
  assert.equal(stdout, "hola");
});
