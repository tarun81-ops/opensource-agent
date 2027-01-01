import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished, inTheWay, stopped, Store } from "../src/main/store.js";
import { checkRepos } from "../src/main/run.js";

const KEY = Buffer.alloc(32, 7);
const folder = () => mkdtempSync(join(tmpdir(), "contributions-"));
const found = (number, status = "unrated") => ({ id: `a/b#${number}`, repo: "a/b", number, title: "t", body: "b", aiQuotes: [], score: 1, status });

test("what is saved is there next time", () => {
  const dir = folder();
  const store = new Store(dir, KEY);
  store.addRepo("a/b");
  store.addRepo("A/B");
  store.syncIssues("a/b", [found(1)]);
  store.updateIssue("a/b#1", { status: "skipped" });
  const again = new Store(dir, KEY);
  assert.deepEqual(again.repos, ["a/b"]);
  assert.equal(again.issues[0].status, "skipped");
  assert.deepEqual(readdirSync(dir), ["contributions.dat"]);
});

test("a damaged file is kept aside instead of being overwritten", () => {
  const dir = folder();
  writeFileSync(join(dir, "contributions.dat"), "{broken");
  assert.deepEqual(new Store(dir, KEY).repos, []);
  assert.ok(readdirSync(dir).some(name => name.startsWith("contributions.damaged")));
});

test("removing a repo removes its issues", () => {
  const store = new Store(folder(), KEY);
  store.addRepo("a/b");
  store.syncIssues("a/b", [found(1)]);
  store.removeRepo("a/b");
  assert.deepEqual([store.repos, store.issues], [[], []]);
});

const run = (store, { rate, collect, ...more } = {}) => checkRepos({
  store, ...more, log: () => {}, batch: 2,
  collect: collect ?? (async () => ({ issues: [1, 2, 3, 4].map(n => found(n)), complete: true })),
  rate: rate ?? (async batch => batch.map(item => ({ id: item.id, ease: 5, ready: true, ai_rule: "none", reason: "r" }))),
});
const withRepo = () => { const store = new Store(folder(), KEY); store.addRepo("a/b"); return store; };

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

test("only the added repo is checked, and its numbers are kept", async () => {
  const dir = folder(), store = new Store(dir, KEY), asked = [], counts = { open: 9, taken: 8, left: 0, unread: 0 };
  store.addRepo("a/b");
  store.addRepo("c/d");
  await run(store, { repos: ["c/d"], collect: async repo => { asked.push(repo); return { issues: [], complete: true, counts }; } });
  assert.deepEqual(asked, ["c/d"]);
  assert.deepEqual(new Store(dir, KEY).counts, { "c/d": counts });
  store.removeRepo("c/d");
  assert.deepEqual(store.counts, {});
});

test("a very large project is rated in parts, the most promising issues first", async () => {
  const store = withRepo(), rated = [];
  const collect = async () => ({ issues: [1, 2, 3, 4, 5].map(n => ({ ...found(n), score: n })), complete: true });
  const rate = async batch => batch.map(({ id }) => { rated.push(id.split("#")[1]); return { id, ease: 5, ready: true, ai_rule: "none", reason: "r" }; });
  await run(store, { collect, rate, limit: 3 });
  assert.deepEqual(rated, ["5", "4", "3"]);
  await run(store, { collect, rate, limit: 3 });
  assert.deepEqual(rated, ["5", "4", "3", "2", "1"]);
});

test("each project's rules go along with its issues", async () => {
  const store = withRepo(), seen = [];
  await run(store, { collect: async () => ({ issues: [found(1)], complete: true, rules: "Use tabs." }), rate: async (batch, rules) => { seen.push(rules); return []; } });
  assert.deepEqual(seen, [{ "a/b": "Use tabs." }]);
});

test("no tokens are spent on rating an issue that someone else has done", async () => {
  const store = withRepo(), seen = [];
  const pulls = [{ number: 9, state: "open", solves: true }];
  await run(store, { collect: async () => ({ issues: [{ ...found(1), pulls }, found(2)], complete: true, open: [9] }), rate: async batch => { seen.push(...batch.map(({ number }) => number)); return []; } });
  assert.deepEqual(seen, [2]);
  store.syncIssues("a/b", [found(1), found(2)], true, undefined, []);
  assert.deepEqual(store.issues.map(issue => issue.pulls), [[], []]);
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

test("a finished fix stays when its issue is closed, and work that was cut off waits to be continued", () => {
  const folder = mkdtempSync(join(tmpdir(), "store-"));
  const store = new Store(folder, KEY);
  store.addRepo("a/b");
  store.syncIssues("a/b", [found(1), found(2)]);
  store.updateIssue("a/b#1", { ease: 9, status: "fixed", fix: { commit: "c", files: [] } });
  store.updateIssue("a/b#2", { ease: 9, status: "solving" });
  store.syncIssues("a/b", [{ ...found(2) }]);
  assert.deepEqual(store.issues.map(item => [item.status, Boolean(item.gone)]), [["fixed", true], ["solving", false]]);
  assert.deepEqual(new Store(folder, KEY).issues.map(item => item.status), ["fixed", "waiting"]);
  store.syncIssues("a/b", [found(1, "discuss"), found(2)]);
  assert.equal(store.issues[0].status, "fixed");
});

test("the saved file cannot be read without the key", () => {
  const dir = folder();
  new Store(dir, KEY).addRepo("secret/project");
  assert.ok(!readFileSync(join(dir, "contributions.dat")).includes("secret/project"));
});

test("a list saved before there was a login is taken over, and the readable file goes away", () => {
  const dir = folder();
  writeFileSync(join(dir, "contributions.json"), JSON.stringify({ repos: ["a/b"], issues: [found(1)] }));
  assert.deepEqual(new Store(dir, KEY).repos, ["a/b"]);
  assert.ok(!existsSync(join(dir, "contributions.json")));
  assert.deepEqual(new Store(dir, KEY).issues.map(item => item.number), [1]);
});

test("settings have safe defaults and refuse other values", () => {
  const dir = folder();
  const store = new Store(dir, KEY);
  assert.deepEqual(store.settings, { lockAfter: 10, lockOnSleep: true, setupLimit: 10, atOnce: 3 });
  store.set("lockAfter", 30);
  assert.throws(() => store.set("lockAfter", 0), /setting/);
  assert.throws(() => store.set("lockOnSleep", "no"), /setting/);
  assert.throws(() => store.set("__proto__", {}), /setting/);
  assert.deepEqual(new Store(dir, KEY).settings, { lockAfter: 30, lockOnSleep: true, setupLimit: 10, atOnce: 3 });
});

test("checking the kept parts goes on after it was cut off", () => {
  const dir = folder();
  const store = new Store(dir, KEY);
  store.addRepo("a/b");
  store.syncIssues("a/b", [found(1)]);
  store.updateIssue("a/b#1", { status: "waiting", keep: [0], fix: { commit: "c", files: [] } });
  const [issue] = new Store(dir, KEY).issues;
  assert.deepEqual([issue.status, issue.keep], ["waiting", [0]]);
});

const fixOf = commit => ({ commit, files: [], approved: true });

test("a fix that is written again comes back when the new try is stopped or finds nothing", () => {
  const issue = { id: "a/b#1", status: "solving", earlier: fixOf("old"), progress: { session: "s" } };
  assert.deepEqual(stopped(issue), { id: "a/b#1", status: "fixed", fix: fixOf("old") });
  const { status, fix, earlier } = finished(issue, { status: "stuck", fix: { problem: "The tests fail.", output: "x" } });
  assert.deepEqual([status, fix.commit, fix.approved, fix.output, earlier], ["fixed", "old", true, undefined, undefined]);
  assert.match(fix.note, /earlier one[^]*The tests fail\./);
});

test("a new fix takes the place of the earlier one and needs a new approval", () => {
  const done = finished({ status: "solving", earlier: fixOf("old") }, { status: "fixed", fix: { commit: "new", files: [] } });
  assert.deepEqual([done.fix, done.earlier, done.progress], [{ commit: "new", files: [] }, undefined, undefined]);
});

test("writing a fix again goes on after it was cut off, with the earlier fix kept", () => {
  const dir = folder(), store = new Store(dir, KEY);
  store.addRepo("a/b");
  store.syncIssues("a/b", [found(1)]);
  store.updateIssue("a/b#1", { status: "solving", fix: undefined, earlier: fixOf("old") });
  store.syncIssues("a/b", []);
  const [issue] = new Store(dir, KEY).issues;
  assert.deepEqual([issue.status, issue.earlier.commit], ["waiting", "old"]);
});

test("work that is cut off again and again is left to the person, with its progress", () => {
  const dir = folder();
  const store = new Store(dir, KEY);
  store.addRepo("a/b");
  store.syncIssues("a/b", [found(1)]);
  store.updateIssue("a/b#1", { status: "solving", progress: { session: "s" } });
  const seen = [];
  for (let time = 0; time < 4; time++) {
    const again = new Store(dir, KEY);
    again.updateIssue("a/b#1", {});
    seen.push(again.issues[0].status);
  }
  assert.deepEqual(seen, ["waiting", "waiting", "waiting", "queued"]);
  assert.deepEqual(new Store(dir, KEY).issues[0].progress, { session: "s" });
});

test("a project is taken by the fix that was not sent or deleted yet", () => {
  const issue = { ...found(1, "queued") };
  const blocks = (status, more) => inTheWay([issue, { ...found(2, status), ...more }], issue)?.number;
  for (const status of ["solving", "waiting", "fixed"]) assert.equal(blocks(status), 2, status);
  for (const status of ["queued", "stuck", "skipped", "unrated"]) assert.equal(blocks(status), undefined, status);
  assert.equal(blocks("fixed", { fix: { approved: true } }), 2);
  assert.equal(blocks("fixed", { fix: { pull: { number: 3 } } }), undefined, "a sent fix");
  assert.equal(blocks("fixed", { repo: "c/d" }), undefined, "another project");
  assert.equal(inTheWay([{ ...issue, status: "fixed" }], issue), undefined, "the issue itself");
});
