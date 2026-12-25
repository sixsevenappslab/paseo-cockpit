import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPrefsStore } from "../server/prefs";

test("folds are deltas per surface and survive a new store", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cockpit-prefs-"));
  const store = createPrefsStore({ dir });
  assert.deepEqual(await store.get(), {
    collapsed: { screen: [], sidebar: [] },
  });
  await store.set("sidebar", "working", true);
  await store.set("sidebar", "working", true);
  await store.set("sidebar", "idle", true);
  await store.set("sidebar", "idle", false);
  assert.deepEqual(await createPrefsStore({ dir }).get(), {
    collapsed: { screen: [], sidebar: ["working"] },
  });
});

for (const warm of [true, false])
  test(`screen and sidebar changing at once both survive (${warm ? "warm" : "cold"} store)`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "cockpit-prefs-"));
    const store = createPrefsStore({ dir });
    if (warm) await store.get();
    await Promise.all([
      store.set("screen", "dead", true),
      store.set("sidebar", "idle", true),
      store.set("sidebar", "working", true),
    ]);
    const expected = {
      collapsed: { screen: ["dead"], sidebar: ["idle", "working"] },
    };
    assert.deepEqual(await store.get(), expected);
    assert.deepEqual(await createPrefsStore({ dir }).get(), expected);
  });

test("an unreadable or foreign prefs file starts empty instead of failing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cockpit-prefs-"));
  await writeFile(
    join(dir, "prefs.json"),
    '{"collapsed":{"screen":["bogus"]}}',
  );
  assert.deepEqual(await createPrefsStore({ dir }).get(), {
    collapsed: { screen: [], sidebar: [] },
  });
});
