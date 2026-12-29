import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/main/store.js";
import { checkRepos } from "../src/main/run.js";

const folder = () => mkdtempSync(join(tmpdir(), "contributions-"));
const found = (number, status = "unrated") => ({ id: `a/b#${number}`, repo: "a/b", number, title: "t", body: "b", aiQuotes: [], score: 1, status });

test("what is saved is there next time", () => {
  const dir = folder();
  const store = new Store(dir);
  store.addRepo("a/b");
  store.addRepo("A/B");
  store.syncIssues("a/b", [found(1)]);
  store.updateIssue("a/b#1", { status: "skipped" });
  const again = new Store(dir);
  assert.deepEqual(again.repos, ["a/b"]);
  assert.equal(again.issues[0].status, "skipped");
  assert.deepEqual(readdirSync(dir), ["contributions.json"]);
});

test("a damaged file is kept aside instead of being overwritten", () => {
  const dir = folder();
  writeFileSync(join(dir, "contributions.json"), "{broken");
  assert.deepEqual(new Store(dir).repos, []);
  assert.ok(readdirSync(dir).some(name => name.startsWith("contributions.damaged")));
});

test("removing a repo removes its issues", () => {
  const store = new Store(folder());
  store.addRepo("a/b");
  store.syncIssues("a/b", [found(1)]);
  store.removeRepo("a/b");
  assert.deepEqual([store.repos, store.issues], [[], []]);
});

const run = (store, { rate, collect, signal } = {}) => checkRepos({
  store, signal, log: () => {}, batch: 2,
  collect: collect ?? (async () => ({ issues: [1, 2, 3, 4].map(n => found(n)), complete: true })),
  rate: rate ?? (async batch => batch.map(item => ({ id: item.id, ease: 5, ready: true, ai_rule: "none", reason: "r" }))),
});
const withRepo = () => { const store = new Store(folder()); store.addRepo("a/b"); return store; };

test("found issues are rated and queued", async () => {
  const store = withRepo();
  await run(store);
  assert.deepEqual(store.issues.map(item => item.status), Array(4).fill("queued"));
});

test("issues stay visible when Claude cannot rate them, and are rated next time", async () => {
  const store = withRepo();
  await assert.rejects(run(store, { rate: async () => { throw new Error("not signed in"); } }), /not signed in/);
  assert.deepEqual(store.issues.map(item => item.status), Array(4).fill("unrated"));
  await run(store);
  assert.ok(store.issues.every(item => item.status === "queued"));
});

test("pausing keeps finished ratings", async () => {
  const store = withRepo();
  const pause = new AbortController();
  await assert.rejects(run(store, { signal: pause.signal, rate: async batch => {
    pause.abort();
    return batch.map(item => ({ id: item.id, ease: 5, ready: true, ai_rule: "none", reason: "r" }));
  } }), { name: "AbortError" });
  assert.equal(store.issues.filter(item => item.status === "queued").length, 2);
});

test("one failing repo does not stop the others", async () => {
  const store = withRepo();
  store.addRepo("gone/repo");
  await run(store, { collect: async repo => { if (repo === "gone/repo") throw new Error("not found"); return { issues: [found(1)], complete: true }; } });
  assert.equal(store.issues.length, 1);
  assert.match(store.notes["gone/repo"], /not found/);
});

test("a repo removed while it is being checked does not come back", async () => {
  const store = withRepo();
  await run(store, { collect: async () => { store.removeRepo("a/b"); return { issues: [found(1)], complete: true }; } });
  assert.deepEqual(store.issues, []);
});

test("issues that were closed or taken leave the list", () => {
  const store = withRepo();
  store.syncIssues("a/b", [found(1), found(2)]);
  store.syncIssues("a/b", [found(2)]);
  assert.deepEqual(store.issues.map(item => item.number), [2]);
  store.syncIssues("a/b", [found(3)], false);
  assert.deepEqual(store.issues.map(item => item.number), [2, 3]);
});

test("ratings and skips survive a new check, unless something changed", () => {
  const store = withRepo();
  const rated = { ease: 9, reason: "r", status: "queued" };
  const check = (...issues) => { store.syncIssues("a/b", issues); return store.issues.map(item => item.status); };
  check(found(1), found(2));
  store.updateIssue("a/b#1", rated);
  store.updateIssue("a/b#2", { status: "skipped", before: "unrated" });
  assert.deepEqual(check(found(1), found(2)), ["queued", "skipped"]);
  assert.deepEqual(check({ ...found(1), body: "new details" }, found(2)), ["unrated", "skipped"]);
  store.updateIssue("a/b#1", rated);
  assert.deepEqual(check({ ...found(1, "by_hand"), body: "new details" }, found(2)), ["by_hand", "skipped"]);
});

test("a finished fix stays when its issue is closed, and stopped work can be started again", () => {
  const folder = mkdtempSync(join(tmpdir(), "store-"));
  const store = new Store(folder);
  store.addRepo("a/b");
  store.syncIssues("a/b", [found(1), found(2)]);
  store.updateIssue("a/b#1", { ease: 9, status: "fixed", fix: { commit: "c", files: [] } });
  store.updateIssue("a/b#2", { ease: 9, status: "solving" });
  store.syncIssues("a/b", [{ ...found(2) }]);
  assert.deepEqual(store.issues.map(item => [item.status, Boolean(item.gone)]), [["fixed", true], ["solving", false]]);
  assert.deepEqual(new Store(folder).issues.map(item => item.status), ["fixed", "queued"]);
  store.syncIssues("a/b", [found(1, "discuss"), found(2)]);
  assert.equal(store.issues[0].status, "fixed");
});
