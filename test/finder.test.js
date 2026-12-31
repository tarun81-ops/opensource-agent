import test from "node:test";
import assert from "node:assert/strict";
import { collect, easiestFirst, group, isClaim, readProject, score, statusAfterRating } from "../src/main/finder.js";

const BODY = "Steps to reproduce: run `parse('')` in src/parser.py. Expected an empty list, got a TypeError instead of it.";
const issue = (extra = {}) => ({
  number: 1, title: "Parser crashes on empty input", body: BODY, comments: 0, author_association: "NONE",
  labels: [], ...extra, ...(extra.labels ? { labels: extra.labels.map(name => ({ name })) } : {}),
});
const fakeGitHub = ({ issues = [], linked = [], pulls = [], done = [], files = {}, open, free }) => ({
  searchAll: async query => query.includes("is:closed") ? done : query.includes("is:pr") ? pulls : query.includes(" linked:pr") ? linked : issues,
  count: async query => query.includes("no:assignee") ? free ?? issues.length : open ?? issues.length,
  file: async (repo, path) => files[path] ?? null,
});

test("clear issues are ready, including hard ones", () => {
  for (const ready of [issue(), issue({ labels: ["enhancement"] }), issue({ comments: 30 }), issue({ body: "x ".repeat(9000) })]) {
    assert.equal(group(ready), "ready");
  }
});

test("undecided or thin issues need discussion", () => {
  for (const unclear of [issue({ title: "[Bounty Proposal $100] Python example" }), issue({ title: "[Bug]" }), issue({ title: "Meta Issue for Project Opinions" }), issue({ body: null }), issue({ labels: ["question"] }), issue({ labels: ["needs-design"] }), issue({ labels: ["bot:needs-product-decision"] }), issue({ labels: ["bot:needs-maintainer-review"] }), issue({ labels: ["bot:no-new-fix-pr"] })]) {
    assert.equal(group(unclear), "discuss", unclear.title);
  }
});

test("declined issues and security reports are dropped", () => {
  for (const dropped of [issue({ labels: ["duplicate"] }), issue({ labels: ["wontfix"] }), issue({ title: "Security: token leak in parser" })]) {
    assert.equal(group(dropped), null);
  }
});

test("a detailed issue scores higher", () => {
  assert.ok(score(issue()) > score(issue({ body: "It is broken somehow ".repeat(6) })));
});

test("a hostile issue body is scored quickly", () => {
  for (const body of ["a/".repeat(32000), "a.".repeat(32000), "I will ".repeat(9000), "x".repeat(65000)]) {
    const start = performance.now();
    score(issue({ body }));
    isClaim(body);
    assert.ok(performance.now() - start < 250, body.slice(0, 8));
  }
});

test("AI bans are recognised and disclosure rules are not mistaken for one", async () => {
  const check = text => readProject(fakeGitHub({ files: { "CONTRIBUTING.md": text } }), "a/b");
  for (const text of ["We do not accept AI-generated pull requests.", "Use of LLMs is strictly prohibited.", "PRs written by ChatGPT will be closed.", "AI contributions are not welcome here.", "We don’t allow AI-written code."]) {
    assert.equal((await check(text)).aiBanned, true, text);
  }
  const disclosure = await check("Please disclose any AI assistance in your pull request.");
  assert.equal(disclosure.aiBanned, false);
  assert.equal(disclosure.aiQuotes.length, 1);
  assert.deepEqual((await check("Run the tests. Do not submit untested code.")).aiQuotes, []);
});

test("the guide and the labels are there when an issue is rated", async () => {
  const { issues, rules } = await collect(fakeGitHub({ issues: [issue({ labels: ["accepted"] })], files: { "contributing.md": "Features need an accepted issue." } }), "a/b");
  assert.equal(rules, "Features need an accepted issue.");
  assert.deepEqual([issues[0].labels, issues[0].guide], [["accepted"], "contributing.md"]);
});

test("collecting sorts issues and marks the taken ones", async () => {
  const github = fakeGitHub({
    issues: [issue({ number: 1 }), issue({ number: 2 }), issue({ number: 4, labels: ["question"] })],
    linked: [issue({ number: 3 })], open: 4,
    pulls: [{ number: 9, title: "x", body: "Fixes #2" }],
  });
  const { issues, complete, open } = await collect(github, "a/b");
  assert.deepEqual(issues.map(item => [item.number, item.status, item.pulls.length, Boolean(item.linked)]), [[3, "unrated", 0, true], [1, "unrated", 0, false], [2, "unrated", 1, false], [4, "discuss", 0, false]]);
  assert.deepEqual(open, [9]);
  assert.equal(complete, true);
});

test("the numbers say where the other open issues went", async () => {
  const none = { merged: 0, closed: 0, waiting: 0, days: undefined };
  const github = fakeGitHub({
    issues: [issue({ number: 1 }), issue({ number: 2 }), issue({ number: 3, labels: ["duplicate"] })],
    pulls: [{ title: "x", body: "Fixes #2" }], open: 10,
  });
  assert.deepEqual((await collect(github, "a/b")).counts, { open: 10, taken: 8, left: 1, unread: 0, outside: none });
  const many = fakeGitHub({ issues: Array.from({ length: 1000 }, (_, at) => issue({ number: at + 1 })), open: 6000, free: 2500 });
  const { counts, complete } = await collect(many, "a/b");
  assert.deepEqual([counts, complete], [{ open: 6000, taken: 3500, left: 0, unread: 1500, outside: none }, false]);
});

test("a title that is only a hidden comment gives way to the first line of the text", async () => {
  const hidden = "<!-- bot:v=1 -->";
  const { issues } = await collect(fakeGitHub({ issues: [issue({ title: hidden, body: `${hidden}\r\n<!-- more -->\r\nThe parser drops the last line. ${BODY}` }), issue({ number: 2, title: hidden, body: hidden })] }), "a/b");
  assert.match(issues.find(({ number }) => number === 1).title, /^The parser drops the last line/);
  assert.equal(issues.find(({ number }) => number === 2).title, "Issue 2");
});

test("a project that bans AI is left to the person", async () => {
  const { issues } = await collect(fakeGitHub({ issues: [issue()], files: { "AI_POLICY.md": "AI is prohibited." } }), "a/b");
  assert.deepEqual(issues.map(item => item.status), ["by_hand"]);
});

test("ratings decide the status", () => {
  const status = (ai_rule, ready = true) => statusAfterRating({ ai_rule, ready });
  assert.deepEqual(["none", "allowed", "unclear", "banned"].map(rule => status(rule)), ["queued", "queued", "check_ai_rule", "by_hand"]);
  assert.equal(status("none", false), "discuss");
});

test("hard issues follow easy ones, and unrated ones come last", () => {
  const sorted = easiestFirst([{ ease: 2, score: 9 }, { score: 9 }, { ease: 9, score: 1 }, { ease: 9, score: 5 }]);
  assert.deepEqual(sorted.map(item => [item.ease, item.score]), [[9, 5], [9, 1], [2, 9], [undefined, 9]]);
});

test("offers to take an issue are recognised", () => {
  for (const text of ["Can I work on this?", "I'd like to take this one", "/assign"]) assert.equal(isClaim(text), true, text);
  assert.equal(isClaim("Same crash here."), false);
});

test("only a contributing file is shown as the guide", async () => {
  const guide = async files => (await readProject(fakeGitHub({ files }), "a/b")).guide;
  assert.equal(await guide({ ".github/pull_request_template.md": "x", "docs/CONTRIBUTING.md": "x" }), "docs/CONTRIBUTING.md");
  assert.equal(await guide({ ".github/pull_request_template.md": "x" }), null);
});

test("collecting also reads how the project treats outside pull requests", async () => {
  const at = new Date().toISOString(), one = { user: { login: "ana" }, author_association: "CONTRIBUTOR", created_at: at, closed_at: at };
  const { issues, counts } = await collect(fakeGitHub({ issues: [issue({ author_association: "MEMBER", created_at: at })], done: [{ ...one, pull_request: { merged_at: at } }, { ...one, pull_request: {} }] }), "a/b");
  assert.deepEqual(counts.outside, { merged: 1, closed: 1, waiting: 0, days: 0 });
  assert.deepEqual([issues[0].byTeam, issues[0].opened], [true, at]);
});
