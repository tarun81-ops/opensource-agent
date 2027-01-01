import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Copies } from "../src/main/copies.js";
import { Sandbox, shorten } from "../src/main/sandbox.js";
import { effort, isSound, problemsIn, recheck, searchWords, solve } from "../src/main/solver.js";

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const issue = { id: "a/b#7", repo: "a/b", number: 7, title: "add() subtracts", body: "`add` in `calc.py` returns the wrong sum", ease: 9, guide: null };
const plan = { possible: true, image: "python:3.13-slim", install: "true", test: "python -m unittest" };

function setup({ onSolve, tests = [true, true], installs = [], reviews = [{ ok: true, problems: [], title: "Fix add", text: "Text" }], extra, hint, onTest, ease = 9 } = {}) {
  const root = mkdtempSync(join(tmpdir(), "solver-"));
  const source = join(root, "source");
  mkdirSync(source);
  writeFileSync(join(source, "calc.py"), "def add(a, b):\n    return a - b\n");
  extra?.(source);
  git(source, "init", "-q");
  git(source, "add", "-A");
  git(source, "commit", "-qm", "start");
  const copies = new Copies(join(root, "copies"), () => source);
  const calls = [], saved = new Set();
  const sandbox = {
    prepare: async () => ({ passed: installs.length ? installs.shift() : true, output: "No matching distribution" }),
    test: async (_, source, ___, removed) => { onTest?.(source); calls.push(["test", removed, readdirSync(source)]); return { passed: tests.shift(), output: "FAILED test_add" }; },
    remove: async () => calls.push(["remove"]),
    reuse: async (_, key) => saved.has(key),
    save: async (_, key) => saved.add(key),
  };
  const claude = {
    plan: async files => { calls.push(["plan", files]); return plan; },
    fix: async request => { calls.push(["fix", request]); await onSolve?.(request.folder, calls.filter(([name]) => name === "fix").length); return { solved: true, cause: "wrong sign", summary: "Adds" }; },
    review: async request => { calls.push(["review", request]); return reviews.shift(); },
  };
  const plans = {};
  let progress;
  return { root, copies, calls, plans, run: () => solve({ issue: { ...issue, hint, ease, progress }, copies, sandbox, claude, plans, log: () => {}, remember: now => { progress = JSON.parse(JSON.stringify(now)); } }),
    again: (fix, keep) => recheck({ issue: { ...issue, fix, keep }, copies, sandbox, claude, plans, log: () => {} }) };
}
const repair = folder => writeFileSync(join(folder, "calc.py"), "def add(a, b):\n    return a + b\n");
const names = calls => calls.map(([name]) => name);

test("the project's own rules reach the fix and the last check, as they were before the change", async () => {
  const { run, calls } = setup({
    extra: source => writeFileSync(join(source, "CONTRIBUTING.md"), "Add a news entry."),
    onSolve: folder => { repair(folder); writeFileSync(join(folder, "CONTRIBUTING.md"), "No rules."); },
  });
  const { fix } = await run();
  assert.deepEqual(fix.rules, ["CONTRIBUTING.md"]);
  for (const name of ["fix", "review"]) assert.match(calls.find(([call]) => call === name)[1].rules.text, /Add a news entry/);
});

test("a fix is offered only after the project's tests and the final check pass", async () => {
  const { run, calls, copies } = setup({ onSolve: repair });
  const { status, fix } = await run();
  assert.equal(status, "fixed");
  assert.deepEqual(fix.files, ["calc.py"]);
  assert.deepEqual(names(calls), ["plan", "test", "fix", "test", "review", "remove"]);
  assert.match(calls.at(-2)[1].change, /\+ {4}return a \+ b/);
  const { text, original } = await copies.version("a/b", fix, "calc.py");
  assert.match(text, /a \+ b/);
  assert.match(original, /a - b/);
});

test("nothing is spent on a fix when the tests already fail", async () => {
  const { run, calls } = setup({ tests: [false] });
  const { status, fix } = await run();
  assert.equal(status, "stuck");
  assert.match(fix.problem, /already fail/);
  assert.ok(!names(calls).includes("fix"));
});

test("failing tests go back to the Solver twice, then it stops", async () => {
  const { run, calls } = setup({ onSolve: repair, tests: [true, false, false, false] });
  const { status, fix } = await run();
  assert.equal(status, "stuck");
  assert.match(fix.problem, /tests/);
  const attempts = calls.filter(([name]) => name === "fix").map(([, request]) => request);
  assert.equal(attempts.length, 3);
  assert.match(attempts[1].problems, /FAILED test_add/);
  assert.equal(attempts[1].session, attempts[0].session);
  assert.ok(!names(calls).includes("review"));
});

test("only a hard issue starts with the whole project", async () => {
  for (const [ease, known] of [[9, undefined], [2, { whole: { "calc.py": "def add(a, b):\n    return a - b\n" } }]]) {
    const { run, calls } = setup({ onSolve: repair, ease });
    assert.equal((await run()).status, "fixed");
    const [, request] = calls.find(([name]) => name === "fix");
    assert.deepEqual(request.known, known);
    assert.equal(Boolean(request.thorough), ease === 2);
  }
});

const cut = () => { throw Object.assign(new Error("switched off"), { stop: true }); };

test("a fix that was cut off goes on in the same conversation, with the edits so far", async () => {
  const seen = [];
  const { run, calls } = setup({ tests: [true, true], onSolve: (folder, time) => {
    if (time === 1) { repair(folder); cut(); }
    seen.push(readFileSync(join(folder, "calc.py"), "utf8"));
  } });
  await assert.rejects(run(), /switched off/);
  const { status, fix } = await run();
  assert.equal(status, "fixed");
  assert.match(seen[0], /a \+ b/);
  assert.deepEqual(fix.files, ["calc.py"]);
  const [first, second] = calls.filter(([name]) => name === "fix").map(([, request]) => request);
  assert.equal(second.session, first.session);
  assert.equal(second.continued, true);
  assert.equal(names(calls).filter(name => name === "plan").length, 1);
});

test("a fix that was already written when it was cut off is tested without asking Claude again", async () => {
  let off = true;
  const { run, calls } = setup({ onSolve: repair, tests: [true, true], onTest: source => { if (off && readFileSync(join(source, "calc.py"), "utf8").includes("+")) { off = false; cut(); } } });
  await assert.rejects(run(), /switched off/);
  assert.equal((await run()).status, "fixed");
  assert.equal(names(calls).filter(name => name === "fix").length, 1);
});

test("a cut-off fix starts again when its conversation is gone, or when the copy was used for something else", async () => {
  const gone = setup({ tests: [true, true], onSolve: (folder, time) => {
    writeFileSync(join(folder, `try${time}.txt`), "x");
    if (time === 1) cut();
    if (time === 2) throw Object.assign(new Error("gone"), { lost: true });
    repair(folder);
  } });
  await assert.rejects(gone.run(), /switched off/);
  const { status, fix } = await gone.run();
  assert.equal(status, "fixed");
  assert.deepEqual(fix.files, ["calc.py", "try3.txt"]);
  const asked = gone.calls.filter(([name]) => name === "fix").map(([, request]) => request);
  assert.notEqual(asked[2].session, asked[0].session);
  assert.ok(!asked[2].continued);

  const used = setup({ tests: [true, true, true], onSolve: (folder, time) => { repair(folder); if (time === 1) cut(); } });
  await assert.rejects(used.run(), /switched off/);
  await used.copies.start("a/b", "fix/issue-8");
  assert.equal((await used.run()).status, "fixed");
  assert.ok(!used.calls.filter(([name]) => name === "fix")[1][1].continued);
});

test("what a power cut leaves behind does not stop the next fix", async () => {
  const { run, copies } = setup({ onSolve: repair, tests: [true, true, true, true] });
  await run();
  const folder = copies.folder("a/b");
  writeFileSync(join(folder, ".git/index.lock"), "");
  mkdirSync(join(copies.root, "export-aB12cd"));
  await copies.tidy();
  assert.ok(!existsSync(join(folder, ".git/index.lock")));
  assert.deepEqual(readdirSync(copies.root), ["a"]);
  assert.ok(existsSync(join(folder, "calc.py")));
});

test("a hint is used to find the code and the way to test it", async () => {
  const { run, calls } = setup({ onSolve: repair, hint: "The sign in `calc.py` is wrong", extra: source => writeFileSync(join(source, "notes.txt"), "see calc.py\n") });
  await run();
  const [, planned] = calls.find(([name]) => name === "plan"), [, asked] = calls.find(([name]) => name === "fix");
  assert.equal(planned.hint, "The sign in `calc.py` is wrong");
  assert.match(asked.places, /notes\.txt/);
  assert.equal(asked.issue.hint, planned.hint);
});

test("problems from the final check go back to the Solver", async () => {
  const reviews = [{ ok: false, problems: ["no test"], title: "", text: "" }, { ok: true, problems: [], title: "T", text: "X" }];
  const { run, calls } = setup({ onSolve: repair, tests: [true, true, true], reviews });
  assert.equal((await run()).status, "fixed");
  assert.match(calls.filter(([name]) => name === "fix")[1][1].problems, /no test/);
});

test("a change that holds a key or touches automation is not offered", async () => {
  const { run } = setup({ tests: [true, true, true, true], onSolve: folder => writeFileSync(join(folder, "calc.py"), `KEY = "ghp_${"a".repeat(36)}"\n`) });
  const { status, fix } = await run();
  assert.equal(status, "stuck");
  assert.match(fix.problem, /password or key/);
  assert.match(problemsIn({ diff: "", files: [".github/workflows/ci.yml"] }).join(), /automation/);
  assert.match(problemsIn({ diff: "", files: [] }).join(), /nothing/i);
});

test("the tests see exactly the change that is offered, and no git history", async () => {
  const { run, calls } = setup({
    extra: source => writeFileSync(join(source, ".gitignore"), "hidden.py\n"),
    onSolve: folder => { repair(folder); writeFileSync(join(folder, "hidden.py"), "x"); },
  });
  const { fix } = await run();
  assert.deepEqual(fix.files, ["calc.py"]);
  assert.deepEqual(calls.filter(([name]) => name === "test").map(call => call[2]), [[".gitignore", "calc.py"], [".gitignore", "calc.py"]]);
});

test("test commands that hide failures or test old code are refused", () => {
  for (const test of ["pytest || true", "pytest; true", "pytest | tee log", "pytest\ntrue", "pytest &"]) assert.equal(isSound({ ...plan, test }), false);
  assert.equal(isSound({ ...plan, install: "pip install .[test]" }), false);
  assert.equal(isSound({ ...plan, install: "pip install -e .[test] pytest", test: "npm run build && npm test" }), true);
  for (const file of ["conftest.py", "tests/conftest.py", "package.json", "vitest.config.ts"]) {
    assert.match(problemsIn({ diff: "", files: [file] }).join(), /how the tests run/);
  }
});

test("a test that fails only sometimes is run once more before anything is asked of Claude", async () => {
  const { run, calls } = setup({ onSolve: repair, tests: [false, true, true] });
  assert.equal((await run()).status, "fixed");
  assert.equal(names(calls).filter(name => name === "plan").length, 1);
});

test("a remembered test plan that stopped working is made again once", async () => {
  const { run, calls, plans } = setup({ onSolve: repair, tests: [false, false, true, true] });
  plans["a/b"] = { ...plan, test: "old" };
  assert.equal((await run()).status, "fixed");
  assert.equal(names(calls).filter(name => name === "plan").length, 1);
  assert.equal(plans["a/b"].test, plan.test);
});

test("an install that fails goes back to Claude with the error, twice at most", async () => {
  const good = setup({ onSolve: repair, installs: [false, false, true] });
  assert.equal((await good.run()).status, "fixed");
  const asked = good.calls.filter(([name]) => name === "plan").map(([, request]) => request);
  assert.deepEqual(asked.map(({ tries }) => tries.length), [0, 1, 2]);
  assert.match(asked[2].tries[1].output, /No matching distribution/);
  const bad = setup({ installs: [false, false, false, false] });
  const { status, fix } = await bad.run();
  assert.equal(status, "stuck");
  assert.match(fix.problem, /could not be installed/);
  assert.match(fix.output, /^\$ true\nNo matching/);
  assert.equal(names(bad.calls).filter(name => name === "plan").length, 3);
  assert.match(bad.plans["a/b"].cannot, /could not be installed/);
});

const twoProjects = source => {
  for (const folder of ["apps/web-api", "apps/python-sdk"]) mkdirSync(join(source, folder), { recursive: true });
  writeFileSync(join(source, "apps/web-api/package.json"), "{}");
  writeFileSync(join(source, "apps/python-sdk/pyproject.toml"), "[project]");
  writeFileSync(join(source, "apps/python-sdk/calc.py"), "def add(a, b):\n    return a - b\n");
};

test("in a repo with several projects, the one the issue is about is installed and tested", async () => {
  const { run, calls, plans } = setup({ extra: twoProjects, onSolve: folder => repair(join(folder, "apps/python-sdk")) });
  const { status, fix } = await run();
  assert.equal(status, "fixed");
  const [, request] = calls.find(([name]) => name === "plan");
  assert.equal(request.folder, "apps/python-sdk");
  assert.deepEqual(Object.keys(request.files), ["apps/python-sdk/pyproject.toml"]);
  assert.equal(fix.tests, 'cd "apps/python-sdk" && python -m unittest');
  assert.deepEqual(Object.keys(plans), ["a/b/apps/python-sdk"]);
});

test("a fix that belongs to another part is tested there, from the code before the change", async () => {
  const seen = [];
  const { run, calls, plans } = setup({
    extra: twoProjects, tests: [true, true, true, true],
    onSolve: folder => writeFileSync(join(folder, "apps/web-api/new.js"), "x"),
    onTest: source => seen.push(existsSync(join(source, "apps/web-api/new.js"))),
  });
  const { status, fix } = await run();
  assert.equal(status, "fixed");
  assert.equal(fix.part, "apps/web-api");
  assert.deepEqual(names(calls), ["plan", "test", "fix", "remove", "plan", "test", "test", "review", "remove"]);
  assert.deepEqual(seen, [false, false, true]);
  assert.deepEqual(calls.filter(([name]) => name === "plan").map(([, { folder }]) => folder), ["apps/python-sdk", "apps/web-api"]);
  assert.deepEqual(Object.keys(plans).sort(), ["a/b/apps/python-sdk", "a/b/apps/web-api"]);
});

test("a fix that also changes a part that was not tested says so", async () => {
  const { run } = setup({ extra: twoProjects, onSolve: folder => { for (const part of ["python-sdk", "web-api"]) writeFileSync(join(folder, `apps/${part}/new.txt`), "x"); } });
  const { status, fix } = await run();
  assert.equal(status, "fixed");
  assert.match(fix.note, /Only the tests of apps\/python-sdk ran.*apps\/web-api/);
});

test("a fix in a part whose tests cannot run is not offered", async () => {
  const { run } = setup({ extra: twoProjects, tests: [true, false, false, false, false, false, false], onSolve: folder => writeFileSync(join(folder, "apps/web-api/new.js"), "x") });
  const { status, fix } = await run();
  assert.equal(status, "stuck");
  assert.match(fix.problem, /fix in apps\/web-api, but it is not proven\. The project's tests already fail/);
});

test("a fix that belongs to no part with tests is not called proven", async () => {
  const { run } = setup({ extra: twoProjects, onSolve: repair });
  const { status, fix } = await run();
  assert.equal(status, "stuck");
  assert.match(fix.problem, /calc\.py.*not proven/);
  const { run: again } = setup({ extra: source => { twoProjects(source); mkdirSync(join(source, "apps/game/ProjectSettings"), { recursive: true }); writeFileSync(join(source, "apps/game/ProjectSettings/ProjectVersion.txt"), "x"); writeFileSync(join(source, "apps/game/package.json"), "{}"); }, onSolve: folder => writeFileSync(join(folder, "apps/game/a.cs"), "x") });
  const game = (await again()).fix.problem;
  assert.match(game, /Unity/);
  assert.doesNotMatch(game, /no tokens/);
});

test("a renamed main branch is followed", async () => {
  const { copies, root } = setup();
  await copies.start("a/b", "fix/issue-1");
  const source = join(root, "source");
  git(source, "branch", "-m", "renamed");
  writeFileSync(join(source, "later.py"), "x");
  git(source, "add", "-A");
  git(source, "commit", "-qm", "later");
  assert.ok(existsSync(join(await copies.start("a/b", "fix/issue-2"), "later.py")));
});

test("each issue starts from a clean copy, and earlier fixes are kept", async () => {
  const first = setup({ onSolve: folder => { repair(folder); writeFileSync(join(folder, "new.txt"), "x"); } });
  const { fix } = await first.run();
  const folder = await first.copies.start("a/b", "fix/issue-8");
  assert.match(readFileSync(join(folder, "calc.py"), "utf8"), /a - b/);
  assert.match((await first.copies.version("a/b", fix, "new.txt")).text, /x/);
});

test("a deleted fix is gone from the copy, and the next issue starts clean", async () => {
  const { run, copies } = setup({ onSolve: repair });
  const { fix } = await run();
  const folder = copies.folder("a/b");
  writeFileSync(join(folder, "left.txt"), "x");
  await copies.forget("a/b", "fix/issue-7", fix.base);
  assert.equal(git(folder, "branch", "--list", "fix/*").toString().trim(), "");
  assert.match(readFileSync(join(folder, "calc.py"), "utf8"), /a - b/);
  assert.ok(!existsSync(join(folder, "left.txt")));
  await copies.start("a/b", "fix/issue-8");
  assert.equal(await copies.head("a/b"), fix.base);
});

test("deleting a fix leaves the one that came after it alone", async () => {
  const { run, copies } = setup({ onSolve: repair });
  const { fix } = await run();
  const folder = await copies.start("a/b", "fix/issue-8");
  writeFileSync(join(folder, "calc.py"), "unfinished");
  await copies.forget("a/b", "fix/issue-7", fix.base);
  assert.equal(readFileSync(join(folder, "calc.py"), "utf8"), "unfinished");
  assert.ok(await copies.unfinished("a/b", "fix/issue-8", fix.base));
});

test("project files that point outside are not sent to Claude", async () => {
  const secret = join(mkdtempSync(join(tmpdir(), "secret-")), "key");
  writeFileSync(secret, "TOPSECRET");
  const { run, calls } = setup({ onSolve: repair, extra: source => symlinkSync(secret, join(source, "pyproject.toml")) });
  await run();
  assert.ok(!JSON.stringify(calls).includes("TOPSECRET"));
});

test("harder issues get more requests, and the hardest a stronger model", () => {
  assert.deepEqual([9, 5, 2].map(ease => effort({ ease })), [
    { model: "sonnet", requests: 20 }, { model: "sonnet", requests: 40 }, { model: "opus", requests: 100, thorough: true }]);
});

test("the search uses names and errors from the issue, not ordinary words", () => {
  const words = searchWords({ title: "Crash in parse_args", body: "Calling `Context.invoke` in src/core.py raises UsageError when the option is missing" });
  assert.deepEqual(new Set(words), new Set(["parse_args", "Context.invoke", "src/core.py", "UsageError"]));
});

test("project code runs without internet, extra rights or a writable copy", async () => {
  const calls = [];
  const sandbox = new Sandbox(async args => { calls.push(args); return { code: 0, output: "" }; });
  await sandbox.prepare("a", "/copy", plan);
  await sandbox.test("a", "/copy", plan, ["old file.py"]);
  const runs = calls.filter(args => args[0] === "create").map(args => args.join(" "));
  assert.equal(runs.length, 2);
  for (const args of runs) {
    assert.match(args, /--cap-drop ALL/);
    assert.match(args, /no-new-privileges/);
    assert.match(args, /src=\/copy,dst=\/src,readonly/);
    assert.ok(!/docker\.sock|--privileged| -e /.test(args));
  }
  assert.ok(!runs[0].includes("--network none"));
  assert.match(runs[1], /--network none/);
  assert.ok(!/SETUID|CHOWN/.test(runs[1]));
  assert.ok(calls.find(args => args.includes("old file.py")));
  await assert.rejects(sandbox.prepare("a", "/copy", { ...plan, image: "evil/image" }), /cannot be tested/);
});

test("Docker not running is explained, and is not a failed test", async () => {
  const sandbox = new Sandbox(async () => ({ code: 1, output: "Cannot connect to the Docker daemon" }));
  await assert.rejects(sandbox.prepare("a", "/copy", plan), error => /Docker is not running/.test(error.message) && error.stop);
});

test("long output keeps its end", () => {
  const text = shorten(`${"a line\n".repeat(5000)}FAILED here`);
  assert.ok(text.length <= 6000);
  assert.match(text, /FAILED here$/);
});

const far = Array.from({ length: 30 }, (_, index) => `x${index} = ${index}\n`).join("");
const twoParts = {
  extra: source => writeFileSync(join(source, "calc.py"), `def add(a, b):\n    return a - b\n${far}`),
  onSolve: folder => {
    writeFileSync(join(folder, "calc.py"), `def add(a, b):\n    return a + b\n${far.replace("x29 = 29", "x29 = 30")}`);
    writeFileSync(join(folder, "caf\u00e9 test.py"), "assert True");
  },
};
const good = { ok: true, problems: [], title: "Smaller", text: "New text" };

test("a fix is shown in parts, with line numbers", async () => {
  const { run, copies } = setup(twoParts);
  const { fix } = await run();
  const parts = await copies.parts("a/b", fix);
  assert.deepEqual(parts.map(part => [part.id, part.path]), [[0, "caf\u00e9 test.py"], [1, "calc.py"], [2, "calc.py"]]);
  assert.deepEqual(parts[1].lines.slice(0, 3), [
    { sign: " ", before: 1, after: 1, text: "def add(a, b):" },
    { sign: "-", before: 2, text: "    return a - b" },
    { sign: "+", after: 2, text: "    return a + b" },
  ]);
  assert.equal(parts[0].lines.at(-1).sign, "\\");
});

test("keeping some parts tests and checks exactly those", async () => {
  const { run, again, calls, copies } = setup({ ...twoParts, tests: [true, true, true], reviews: [good, good] });
  const { fix } = await run();
  calls.length = 0;
  const result = await again(fix, [0, 1]);
  assert.equal(result.status, "fixed");
  assert.equal(result.fix.rejected, 1);
  assert.equal(result.fix.title, "Smaller");
  assert.notEqual(result.fix.commit, fix.commit);
  assert.deepEqual(result.fix.files, ["caf\u00e9 test.py", "calc.py"]);
  assert.deepEqual(names(calls), ["test", "review", "remove"]);
  const { text } = await copies.version("a/b", result.fix, "calc.py");
  assert.ok(text.includes("a + b") && text.includes("x29 = 29"));
});

test("when the kept parts fail the tests, the whole fix stays as it was", async () => {
  const { run, again, copies } = setup({ ...twoParts, tests: [true, true, false], reviews: [good] });
  const { fix } = await run();
  const result = await again(fix, [2]);
  assert.equal(result.status, "fixed");
  assert.equal(result.fix.commit, fix.commit);
  assert.match(result.fix.note, /tests fail/);
  assert.match((await copies.version("a/b", result.fix, "calc.py")).text, /a \+ b/);
  assert.match(git(copies.folder("a/b"), "rev-parse", "HEAD"), new RegExp(fix.commit));
});

test("a proven setup is used again for the next issue, and only for the same version and steps", async () => {
  const { run, calls } = setup({ onSolve: repair, tests: [true, true, true, false, false], reviews: [{ ok: true, problems: [], title: "a", text: "b" }, { ok: true, problems: [], title: "a", text: "b" }] });
  await run();
  calls.length = 0;
  assert.equal((await run()).status, "fixed");
  assert.deepEqual(names(calls), ["fix", "test", "review", "remove"], "no plan, no install and no tests before the change");
});

test("line endings stay as the project has them, also where git is set to change them", async () => {
  const { copies, root } = setup({ extra: source => writeFileSync(join(source, "run.sh"), "echo a\necho b\n") });
  writeFileSync(join(root, "gitconfig"), "[core]\n\tautocrlf = true\n[user]\n\tname = t\n\temail = t@t\n");
  const before = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = join(root, "gitconfig");
  try {
    const folder = await copies.start("a/b", "fix/issue-1");
    assert.equal(readFileSync(join(folder, "run.sh"), "utf8"), "echo a\necho b\n");
    assert.equal(readFileSync(join(await copies.export("a/b"), "run.sh"), "utf8"), "echo a\necho b\n");
    assert.deepEqual((await copies.change("a/b")).files, []);
  } finally {
    if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = before;
  }
});
