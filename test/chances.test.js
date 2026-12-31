import test from "node:test";
import assert from "node:assert/strict";
import { chanceOf, outsideOf, suggested } from "../src/main/chances.js";

const NOW = Date.parse("2026-12-31T00:00:00Z"), ago = days => new Date(NOW - days * 86_400_000).toISOString();
let number = 0;
const pull = (by, { from = "NONE", merged = false, took = 3, closed = 10, type = "User" } = {}) => ({
  number: ++number, user: { login: by, type }, author_association: from, created_at: ago(closed + took), closed_at: ago(closed), pull_request: { merged_at: merged ? ago(closed) : null },
});
const waiting = (by, days, more = {}) => ({ number: ++number, user: { login: by, type: "User" }, author_association: "NONE", created_at: ago(days), pull_request: {}, ...more });
const many = (count, make) => Array.from({ length: count }, (_, at) => make(at));

test("a project's record counts only people from outside", () => {
  const closed = [
    pull("ann", { from: "CONTRIBUTOR", merged: true, took: 2 }), pull("ben", { from: "CONTRIBUTOR", merged: true, took: 8 }), pull("cat"),
    pull("boss", { from: "MEMBER", merged: true }), pull("helper", { from: "COLLABORATOR" }), pull("robot", { type: "Bot", merged: true }),
    pull("old", { closed: 500 }),
  ];
  assert.deepEqual(outsideOf(closed, [], NOW), { merged: 2, closed: 1, waiting: 0, days: 5 });
});

test("someone with many merged pull requests is part of the team, whatever GitHub shows", () => {
  const closed = [...many(6, () => pull("staff", { from: "CONTRIBUTOR", merged: true })), pull("cat")];
  assert.deepEqual(outsideOf(closed, [], NOW), { merged: 0, closed: 1, waiting: 0, days: undefined });
});

test("pull requests that were left waiting count, new ones and very old ones do not", () => {
  const closed = [pull("ann", { from: "CONTRIBUTOR", merged: true, closed: 90 }), pull("cat")];
  const open = [waiting("dan", 60), waiting("eve", 5), waiting("fay", 900), waiting("boss", 60, { author_association: "OWNER" })];
  assert.equal(outsideOf(closed, open, NOW).waiting, 1);
});

const issue = (more = {}) => ({ id: `a/b#${++number}`, repo: "a/b", labels: [], ease: 5, wanted: 5, status: "queued", opened: ago(20), ...more });
const open = { merged: 16, closed: 4, waiting: 0, days: 3 }, shut = { merged: 1, closed: 41, waiting: 0, days: 3 };

test("without a project's record there is no estimate", () => {
  assert.equal(chanceOf(issue(), undefined, NOW), undefined);
});

test("the project's record weighs most", () => {
  const best = issue({ ease: 10, wanted: 10, labels: ["help wanted"], byTeam: true });
  assert.equal(chanceOf(best, open, NOW).level, "good");
  assert.equal(chanceOf(best, shut, NOW).level, "low");
  assert.ok(chanceOf(issue(), open, NOW).score > chanceOf(best, shut, NOW).score);
});

test("what the maintainers said, and a small wanted change, raise the chance", () => {
  const plain = chanceOf(issue(), open, NOW).score;
  for (const more of [{ labels: ["Help Wanted"] }, { labels: ["good first issue"] }, { byTeam: true }, { replied: true }, { ease: 9 }, { wanted: 9 }]) assert.ok(chanceOf(issue(more), open, NOW).score > plain, JSON.stringify(more));
  for (const more of [{ ease: 1 }, { wanted: 1 }, { opened: ago(1200) }, { pulls: [{ number: 4, state: "closed" }] }]) assert.ok(chanceOf(issue(more), open, NOW).score < plain, JSON.stringify(more));
});

test("it says why, with the numbers", () => {
  const { good, bad, record } = chanceOf(issue({ labels: ["help wanted"], opened: ago(1200) }), open, NOW);
  assert.deepEqual(good, ["The maintainers labelled it “help wanted”"]);
  assert.deepEqual(record, { text: "This project merged 16 of 20 recent pull requests from outside its team, usually within 3 days", good: true });
  assert.deepEqual(bad, ["It has been open for 3 years"]);
  assert.match(chanceOf(issue(), shut, NOW).record.text, /merged only 1 of 42 recent/);
});

test("few pull requests are not taken as proof", () => {
  assert.ok(chanceOf(issue(), { merged: 1, closed: 0, waiting: 0, days: 1 }, NOW).score < chanceOf(issue(), open, NOW).score);
  const none = chanceOf(issue(), { merged: 0, closed: 0, waiting: 0 }, NOW);
  assert.equal(none.level, "fair");
  assert.match(none.record.text, /too few/);
});

test("only free, rated issues are suggested, the best chance first", () => {
  const issues = [issue({ id: "plain" }), issue({ id: "best", byTeam: true }), issue({ id: "taken", pulls: [{ number: 1, state: "open", solves: true }] }), issue({ id: "talk", status: "discuss" }), issue({ id: "shut", repo: "c/d" }), issue({ id: "unknown", repo: "e/f" })];
  assert.deepEqual(suggested(issues, { "a/b": { outside: open }, "c/d": { outside: shut }, "e/f": {} }).map(({ id }) => id), ["best", "plain", "shut"]);
});
