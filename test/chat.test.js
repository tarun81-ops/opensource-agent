import assert from "node:assert/strict";
import { test } from "node:test";
import { about, Chats, named } from "../src/main/chat.js";
import { chat } from "../src/main/claude.js";

const issue = (repo, number, more = {}) => ({ id: `${repo}#${number}`, repo, number, title: `Issue ${number}`, body: "Long text", status: "queued", ease: 8, reason: "Small", ...more });
const until = async check => { while (!check()) await new Promise(resolve => setTimeout(resolve, 5)); };

function setup(ask) {
  const store = { chats: {}, repos: ["a/b", "c/d"], setChat(repo, messages) { if (this.repos.includes(repo)) this.chats[repo] = messages; } };
  const shown = [];
  const chats = new Chats({ store, show: repo => shown.push(repo), facts: repo => ({ project: repo }), folder: async repo => `/x/${repo}`, ask });
  return { store, shown, chats };
}

test("the facts are about one project only, with the fix that runs there", () => {
  const issues = [issue("a/b", 1, { status: "solving" }), issue("a/b", 2), issue("c/d", 3)];
  const live = { id: "a/b#1", time: 120_000, doing: "Claude is writing", output: "ok", entries: [{ kind: "read", text: "a.py" }] };
  const facts = about({ repo: "a/b", issues, live, view: { path: "a.py" } });
  assert.deepEqual(facts.issues.map(({ number, status }) => [number, status]), [[1, "a fix is being written now"], [2, "ready to fix"]]);
  assert.deepEqual([facts.fix_in_progress.issue, facts.fix_in_progress.minutes, facts.fix_in_progress.steps], [1, 2, ["read: a.py"]]);
  assert.ok(!JSON.stringify(facts).includes("c/d"));
  assert.equal(about({ repo: "c/d", issues, live }).fix_in_progress, undefined);
});

test("issues named in a question come with their text", () => {
  const issues = [issue("a/b", 1), issue("a/b", 12), issue("c/d", 12)];
  assert.deepEqual(named("What is #12 about? And issue 1?", "a/b", issues).map(({ number }) => number), [1, 12]);
  assert.deepEqual(named("Are there 12 tests?", "a/b", issues), []);
});

test("two projects are answered at the same time, each in its own conversation", async () => {
  const open = [];
  const { chats, store } = setup(request => new Promise(resolve => open.push({ request, resolve })));
  chats.send("a/b", "One?");
  chats.send("c/d", "Two?");
  assert.throws(() => chats.send("a/b", "More?"), /still answering/);
  await until(() => open.length === 2);
  assert.deepEqual(open.map(({ request }) => [request.question, request.folder, request.facts.project]), [["One?", "/x/a/b", "a/b"], ["Two?", "/x/c/d", "c/d"]]);
  open[1].resolve("Second");
  await until(() => !chats.state("c/d").busy);
  assert.ok(chats.state("a/b").busy);
  open[0].resolve("First");
  await until(() => !chats.state("a/b").busy);
  assert.deepEqual(store.chats["a/b"].map(({ from, text }) => [from, text]), [["person", "One?"], ["claude", "First"]]);
  chats.send("a/b", "And then?");
  await until(() => open.length === 3);
  assert.deepEqual(open[2].request.earlier, [{ from: "person", text: "One?" }, { from: "claude", text: "First" }]);
});

test("a failed or stopped answer says so, and is not repeated to Claude", async () => {
  let fail = true;
  const seen = [];
  const { chats, store } = setup(async (request, { signal }) => {
    seen.push(request.earlier);
    if (fail) throw new Error("Claude Code is not signed in.");
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  });
  chats.send("a/b", "One?");
  await until(() => !chats.state("a/b").busy);
  assert.equal(store.chats["a/b"][1].text, "Claude Code is not signed in.");
  fail = false;
  chats.send("a/b", "Two?");
  await until(() => seen.length === 2);
  assert.deepEqual(seen[1], [{ from: "person", text: "One?" }]);
  chats.stop("a/b");
  await until(() => !chats.state("a/b").busy);
  assert.deepEqual([store.chats["a/b"].at(-1).from, store.chats["a/b"].at(-1).text], ["app", "You stopped this answer."]);
  chats.clear("a/b");
  assert.deepEqual(chats.state("a/b").messages, []);
  assert.throws(() => chats.send("a/b", " "), /Write a question/);
});

test("Claude can only read during a chat, and leaves no conversation on disk", async () => {
  let given;
  const run = async (args, input) => {
    given = { args, input: JSON.parse(input) };
    return { stdout: JSON.stringify({ type: "result", structured_output: { answer: " Fine. " } }) };
  };
  assert.equal(await chat({ question: "How is it going?", earlier: [], facts: { project: "a/b" }, folder: "/x" }, { run }), "Fine.");
  assert.equal(given.args[given.args.indexOf("--tools") + 1], "Read,Grep,Glob");
  assert.ok(given.args.includes("--no-session-persistence") && !given.args.includes("acceptEdits"));
  assert.equal(given.input.question, "How is it going?");
});
