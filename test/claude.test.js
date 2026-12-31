import test from "node:test";
import assert from "node:assert/strict";
import { childEnv, fix, plan, rate, review } from "../src/main/claude.js";

const issues = [{ id: "a/b#1", title: "t", body: "b".repeat(5000), aiQuotes: [], needsServices: false }];
const verdict = { id: "a/b#1", ease: 9, ready: true, ai_rule: "none", reason: "small" };
const answer = output => async () => ({ stdout: JSON.stringify({ is_error: false, structured_output: { issues: output } }) });

test("keys and GitHub tokens never reach Claude Code", () => {
  const env = childEnv({ PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "x", ANTHROPIC_AUTH_TOKEN: "x", GH_TOKEN: "x", GITHUB_TOKEN: "x" });
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h" });
});

test("Claude gets no tools and a shortened issue", async () => {
  let call;
  await rate(issues, { run: async (args, input) => { call = { args, input }; return answer([verdict])(); } });
  assert.equal(call.args[call.args.indexOf("--tools") + 1], "");
  assert.ok(call.input.length < 2000);
});

test("a project's rules are sent once, however many of its issues are rated", async () => {
  let sent;
  const two = [{ ...issues[0], repo: "a/b", labels: ["accepted"] }, { ...issues[0], id: "a/b#2", repo: "a/b" }];
  await rate(two, { rules: { "a/b": "Features need an accepted issue." }, run: async (args, input) => { sent = input; return answer([verdict])(); } });
  assert.equal(sent.split("Features need an accepted issue.").length, 2);
  const { projects, issues: asked } = JSON.parse(sent);
  assert.equal(projects["a/b"].contribution_rules, "Features need an accepted issue.");
  assert.deepEqual(asked.map(({ project, labels }) => [project, labels]), [["a/b", ["accepted"]], ["a/b", []]]);
});

test("the fix and the last check are told to follow the project's rules", async () => {
  const calls = [];
  const run = async (args, input) => { calls.push({ prompt: args[args.indexOf("--system-prompt") + 1], input: JSON.parse(input) }); return { stdout: JSON.stringify({ structured_output: {} }) }; };
  const rules = { files: ["CONTRIBUTING.md"], text: "Add a news entry.", template: "## Why" };
  await fix({ issue: { title: "t", body: "b" }, folder: "/copy", session: "s", model: "sonnet", requests: 20, places: "", rules, tests: "" }, { run });
  await review({ issue: { number: 1, title: "t", body: "b" }, change: "+x", rules }, { run });
  for (const { prompt, input } of calls) {
    assert.match(prompt, /rules holds the project's own/);
    assert.equal(input.rules, "Add a news entry.");
  }
  assert.equal(calls[1].input.pull_request_template, "## Why");
});

test("only valid ratings for the asked issues are kept", async () => {
  const bad = [{ ...verdict, id: "evil/x#1" }, { ...verdict, ease: 99 }, { ...verdict, wanted: 0 }, { ...verdict, ai_rule: "sure" }, null];
  assert.deepEqual(await rate(issues, { run: answer(bad) }), []);
  assert.deepEqual(await rate(issues, { run: answer([verdict]) }), [verdict]);
  assert.deepEqual(await rate(issues, { run: answer([{ ...verdict, wanted: 8 }]) }), [{ ...verdict, wanted: 8 }]);
});

test("being signed out and being missing are explained", async () => {
  const signedOut = async () => ({ stdout: JSON.stringify({ is_error: true, result: "Not logged in · Please run /login" }) });
  await assert.rejects(rate(issues, { run: signedOut }), /not signed in/);
  const missing = async () => { throw Object.assign(new Error("spawn"), { code: "ENOENT" }); };
  await assert.rejects(rate(issues, { run: missing }), /not installed/);
});

test("the Solver is confined to the project and keeps one conversation across retries", async () => {
  const calls = [];
  const run = async (args, input, options) => { calls.push({ args, input, options }); return { stdout: JSON.stringify({ structured_output: { solved: true, cause: "", summary: "" } }) }; };
  const request = { issue: { title: "t", body: "b" }, folder: "/copy", session: "s", model: "sonnet", requests: 20, places: "", tests: "" };
  await fix(request, { run });
  await fix({ ...request, problems: "FAILED" }, { run });
  for (const { args, options } of calls) {
    for (const flag of ["--restricted", "--safe-mode", "--strict-mcp-config"]) assert.ok(args.includes(flag));
    assert.equal(args[args.indexOf("--tools") + 1], "Read,Grep,Glob,Edit,Write");
    assert.ok(!args.join(" ").includes("bypassPermissions"));
    assert.equal(options.folder, "/copy");
  }
  assert.ok(calls[0].args.includes("--session-id"));
  assert.ok(calls[1].args.includes("--resume"));
});

test("a hard fix is told to know the whole project first, also when it is corrected", async () => {
  const calls = [];
  const run = async (args, input, options) => { calls.push({ prompt: args[args.indexOf("--system-prompt") + 1], input, options }); return { stdout: JSON.stringify({ structured_output: {} }) }; };
  const request = { issue: { title: "t", body: "b" }, folder: "/copy", session: "s", model: "opus", requests: 100, thorough: true, known: { map: "a.py" } };
  await fix(request, { run });
  await fix({ ...request, problems: "FAILED" }, { run });
  assert.equal(JSON.parse(calls[0].input).map, "a.py");
  assert.ok(calls.every(({ prompt, options }) => /know the whole project/.test(prompt) && !/only the parts that matter/.test(prompt) && options.minutes > 40));
});

test("a fix that was cut off continues its conversation, and a missing one is told apart", async () => {
  const calls = [];
  const run = async (args, input) => { calls.push({ args, input }); return { stdout: JSON.stringify({ structured_output: {} }) }; };
  const request = { issue: { title: "t", body: "b" }, folder: "/copy", session: "s", model: "sonnet", requests: 20, continued: true };
  await fix({ ...request, problems: "" }, { run });
  await fix({ ...request, problems: "FAILED" }, { run });
  assert.ok(calls.every(({ args, input }) => args.includes("--resume") && /was stopped while you worked/.test(input)));
  assert.match(calls[1].input, /FAILED/);
  const missing = async () => ({ stdout: JSON.stringify({ type: "result", is_error: true, errors: ["No conversation found with session ID: s"] }) });
  await assert.rejects(fix(request, { run: missing }), error => error.lost && !error.stop);
});

test("a hint reaches Claude as the person's own words, apart from the issue text", async () => {
  const calls = [];
  const run = async (args, input) => { calls.push({ prompt: args[args.indexOf("--system-prompt") + 1], input: JSON.parse(input) }); return { stdout: JSON.stringify({ structured_output: {} }) }; };
  const request = { issue: { title: "t", body: "b", hint: "Look at the cache" }, folder: "/copy", session: "s", model: "sonnet", requests: 20 };
  await fix(request, { run });
  await plan({ folder: ".", files: {}, hint: "Use tox" }, { run });
  await fix({ ...request, issue: { title: "t", body: "b" } }, { run });
  assert.deepEqual(calls.map(({ input }) => input.hint), ["Look at the cache", "Use tox", undefined]);
  assert.equal(calls[0].input.text, "b");
  assert.ok(calls.slice(0, 2).every(({ prompt }) => /hint is from the person/.test(prompt)));
});

test("running out of requests is not the same as being signed out", async () => {
  const run = async () => ({ stdout: JSON.stringify({ is_error: true, subtype: "error_max_turns" }) });
  const request = { issue: { title: "t", body: "b" }, folder: "/copy", session: "s", model: "sonnet", requests: 20 };
  await assert.rejects(fix(request, { run }), error => /20 requests/.test(error.message) && !error.stop);
});
