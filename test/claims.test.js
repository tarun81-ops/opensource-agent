import test from "node:test";
import assert from "node:assert/strict";
import { claimOf, duplicate, joined, openPulls, pullsOf } from "../src/main/claims.js";

const pull = (number, more = {}) => ({ number, title: `Change ${number}`, body: "", state: "open", user: { login: "ana" }, pull_request: {}, ...more });
const known = (number, state, solves = true) => ({ number, title: "x", by: "ana", state, solves });

test("an issue that names its pull request is taken, even when the pull request does not name the issue", () => {
  const found = openPulls([{ number: 5051, body: "Add a timeout.\n\nImplemented in PR #4932." }, { number: 6, body: "Like #6000." }], [pull(4932, { title: "Configurable timeout" })], "a/b");
  assert.deepEqual([...found], [[5051, [{ number: 4932, title: "Configurable timeout", by: "ana", state: "open", solves: true }]]]);
});

test("a pull request that only mentions an issue is told apart from one that solves it", () => {
  const found = openPulls([], [pull(9, { body: "Fixes #1. Related to #2, https://github.com/a/b/issues/3 and other/repo#4" })], "a/b");
  assert.deepEqual([...found].map(([issue, [{ solves }]]) => [issue, solves]), [[1, true], [2, false], [3, false]]);
});

test("asking about one issue finds open, merged and closed pull requests", async () => {
  const github = {
    timeline: async () => [
      { event: "cross-referenced", source: { issue: pull(10, { state: "closed", body: "Closes #5", pull_request: { merged_at: "2026-01-01" }, repository: { full_name: "A/b" } }) } },
      { event: "cross-referenced", source: { issue: pull(11, { state: "closed" }) } },
      { event: "cross-referenced", source: { issue: pull(12, { repository: { full_name: "other/repo" } }) } },
      { event: "cross-referenced", source: { issue: { number: 13, title: "An issue", state: "open" } } },
      { event: "commented", author_association: "MEMBER", user: { type: "User" }, body: "This was fixed in https://github.com/a/b/pull/14, not #15, and #404 is gone" },
    ],
    issue: async (repo, number) => {
      if (number === 404) throw Object.assign(new Error("not found"), { status: 404 });
      return { 5: { state: "open", body: "Broken. See #5" }, 14: pull(14), 15: { number: 15, state: "open" } }[number];
    },
  };
  const { pulls, closed, replied } = await pullsOf(github, "a/b", 5);
  assert.deepEqual([closed, replied], [false, true]);
  assert.deepEqual(pulls.map(({ number, state, solves }) => [number, state, solves]), [[10, "merged", true], [11, "closed", false], [14, "open", true]]);
});

test("the verdict says whether the work is still free", () => {
  const kind = issue => { const { kind, taken } = claimOf(issue); return [kind, taken]; };
  assert.deepEqual(kind({ pulls: [known(1, "closed"), known(2, "open", false)], asked: 1 }), ["open", true]);
  assert.deepEqual(kind({ pulls: [known(1, "merged")], asked: 1 }), ["merged", true]);
  assert.deepEqual(kind({ pulls: [known(1, "merged", false)], asked: 1 }), ["free", false]);
  assert.deepEqual(kind({ pulls: [known(1, "closed")], linked: true, asked: 1 }), ["tried", false]);
  assert.deepEqual(kind({ linked: true }), ["linked", true]);
  assert.deepEqual(kind({}), ["unknown", false]);
  assert.deepEqual(kind({ pulls: [known(7, "open")], fix: { pull: { number: 7 } }, asked: 1 }), ["free", false]);
  assert.deepEqual(kind({ pulls: [{ ...known(7, "open"), mine: true }], asked: 1 }), ["free", false]);
  assert.match(duplicate(claimOf({ pulls: [known(4932, "open")] })), /#4932 by ana is already open.*duplicate/);
});

test("a new check frees an issue when its pull request is no longer open", () => {
  const old = { pulls: [known(1, "open"), known(2, "closed")], asked: 5 };
  assert.deepEqual(joined(old, { pulls: [] }, [9]), { pulls: [known(2, "closed")], linked: undefined, asked: undefined });
  assert.deepEqual(joined(old, { pulls: [] }, [1]).asked, 5);
  assert.equal(joined(old, { pulls: [] }).pulls.length, 2);
  assert.equal(joined({ asked: 5 }, { linked: true }, []).asked, undefined);
});

test("hostile text is read quickly", () => {
  for (const body of ["fixed in ".repeat(10_000), "#1".repeat(50_000), "a/b".repeat(40_000), "closed by" + " ".repeat(99_000)]) {
    const start = performance.now();
    openPulls([{ number: 1, body }], [pull(1, { body })], "a/b");
    assert.ok(performance.now() - start < 500, body.slice(0, 9));
  }
});
