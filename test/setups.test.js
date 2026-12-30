import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sandbox } from "../src/main/sandbox.js";
import { bytes, tooMany } from "../src/main/setups.js";
import { Store } from "../src/main/store.js";

const GB = 1e9;
const key = letter => letter.repeat(32);
const [A, B, C] = ["a", "b", "c"].map(key);

test("Docker's sizes are read", () => {
  assert.deepEqual(["0B", "850kB", "3.015MB", "1.3GB", "2TB"].map(bytes), [0, 850_000, 3_015_000, 1_300_000_000, 2e12]);
  assert.throws(() => bytes("N/A"));
});

test("the setups unused for longest go first, and only as many as needed", () => {
  const setups = [{ key: A, size: 4 * GB, used: 30 }, { key: B, size: 4 * GB, used: 10 }, { key: C, size: 4 * GB, used: 20 }];
  const keys = limit => tooMany(setups, limit).map(item => item.key);
  assert.deepEqual(keys(12 * GB), []);
  assert.deepEqual(keys(10 * GB), [B]);
  assert.deepEqual(keys(5 * GB), [B, C]);
});

test("a setup larger than the limit does not push out the others", () => {
  const setups = [{ key: A, size: 11 * GB, used: 30 }, { key: B, size: 4 * GB, used: 10 }];
  assert.deepEqual(tooMany(setups, 10 * GB).map(item => item.key), [A]);
});

/** Docker as the app sees it: names that point at images, and images that have a size. */
function pretendDocker(images, others = {}) {
  const names = new Map(Object.entries({ ...Object.fromEntries(Object.keys(images).map(item => [`contributions-ready-${item}`, item])), ...others }));
  const run = async args => {
    const [first, second] = args;
    const answer = (output, code = 0) => ({ code, output });
    if (first === "tag") {
      const id = names.get(args[1]);
      if (id) names.set(args[2], id);
      return answer("", id ? 0 : 1);
    }
    if (first === "images") return answer([...names].map(([name, id]) => `${name} ${id} 2026-12-01 10:00:00 +0000 UTC`).join("\n"));
    if (first === "system") return answer(JSON.stringify([...new Set(names.values())].map(id => ({ ID: id, UniqueSize: `${images[id] ?? 9}GB`, Size: "99GB" }))));
    if (first === "image" && second === "rm") return answer("", names.delete(args.at(-1)) ? 0 : 1);
    return answer("4");
  };
  return { run, names: () => [...names.keys()].sort() };
}
const newStore = () => new Store(mkdtempSync(join(tmpdir(), "setups-")), Buffer.alloc(32, 7));
const at = (store, item, used) => { store.setups[item] = { name: "a/b", used }; };

test("saving a setup makes room by deleting only the app's own oldest ones", async () => {
  const docker = pretendDocker({ [A]: 4, [B]: 4, [C]: 4 }, { "contributions-work": C, postgres: "db", "contributions-ready-mine": "x" });
  const store = newStore();
  at(store, A, 2);
  at(store, B, 1);
  await new Sandbox(docker.run, undefined, undefined, store).save("contributions-work", C, "a/b");
  assert.deepEqual(docker.names(), ["contributions-ready-mine", `contributions-ready-${A}`, `contributions-ready-${C}`, "contributions-work", "postgres"].sort());
  assert.deepEqual(Object.keys(store.setups).sort(), [A, C]);
  assert.equal(store.setups[C].name, "a/b");
});

test("using a setup again makes it the newest", async () => {
  const docker = pretendDocker({ [A]: 4, [B]: 4, [C]: 4 }, { work: C });
  const store = newStore();
  at(store, A, 1);
  at(store, B, 2);
  const sandbox = new Sandbox(docker.run, undefined, undefined, store);
  assert.equal(await sandbox.reuse("other", A, "a/b"), true);
  await sandbox.save("work", C, "a/b");
  assert.ok(docker.names().includes(`contributions-ready-${A}`));
  assert.ok(!docker.names().includes(`contributions-ready-${B}`));
});

test("a setup that is larger than the limit is not kept, and the app says so", async () => {
  const docker = pretendDocker({ [C]: 12 }, { work: C });
  const said = [];
  await new Sandbox(docker.run, text => said.push(text), undefined, newStore()).save("work", C, "a/b");
  assert.deepEqual(docker.names(), ["work"]);
  assert.match(said.join(""), /12 GB.*limit of 10 GB/);
});

test("a fix goes on when Docker cannot say how large the setups are", async () => {
  const docker = pretendDocker({ [A]: 4 }, { work: A });
  const run = async args => args[0] === "system" ? { code: 1, output: "error" } : docker.run(args);
  await new Sandbox(run, undefined, undefined, newStore()).save("work", A, "a/b");
  assert.ok(docker.names().includes(`contributions-ready-${A}`));
});

test("all saved setups can be deleted at once", async () => {
  const docker = pretendDocker({ [A]: 4, [B]: 2 }, { postgres: "db" });
  const store = newStore();
  const sandbox = new Sandbox(docker.run, undefined, undefined, store);
  assert.deepEqual((await sandbox.setups()).map(({ size }) => size), [4 * GB, 2 * GB]);
  assert.equal(await sandbox.deleteSetups(), 2);
  assert.deepEqual(docker.names(), ["postgres"]);
});

test("the limit and the last use are remembered", () => {
  const folder = mkdtempSync(join(tmpdir(), "setups-")), secret = Buffer.alloc(32, 7);
  const store = new Store(folder, secret);
  assert.equal(store.settings.setupLimit, 10);
  store.set("setupLimit", 5);
  store.useSetup(A, "a/b");
  assert.throws(() => store.set("setupLimit", 7));
  const again = new Store(folder, secret);
  assert.equal(again.settings.setupLimit, 5);
  assert.equal(again.setups[A].name, "a/b");
});
