import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import electron from "electron";
import { _electron } from "playwright-core";

export const home = mkdtempSync(join(tmpdir(), "contributions-app-"));
const bin = join(home, "bin");
mkdirSync(bin);
if (existsSync(join(homedir(), ".pki"))) symlinkSync(join(homedir(), ".pki"), join(home, ".pki"));
writeFileSync(join(home, ".profile"), `export PATH="${bin}:$PATH"\n`);
export const claude = (signedIn) => {
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
if (process.argv.includes("--version")) process.exit();
const prompt = process.argv[process.argv.indexOf("--system-prompt") + 1];
const usage = { input_tokens: 400, cache_creation_input_tokens: 2100, cache_read_input_tokens: 9000, output_tokens: 350 };
const answer = output => { console.log(JSON.stringify({ type: "result", is_error: false, structured_output: output, usage, total_cost_usd: 0.031 })); process.exit(); };
let message = 0;
const does = (...content) => { console.log(JSON.stringify({ type: "assistant", message: { id: String(message++), content, usage } })); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400); };
const uses = (name, input) => ({ type: "tool_use", name, input });
let input = ""; process.stdin.on("data", part => input += part).on("end", () => {
  if (/own unit tests/.test(prompt)) return answer({ possible: true, reason: "", image: "python:3.13-slim", install: "true", test: "python -m compileall -q src" });
  if (/last check/.test(prompt)) return answer({ ok: true, problems: [], title: "Fix it", text: "Fixes the issue. AI (Claude Code) was used.", notes: "The missing value is set once. A maintainer may ask why it is set there." });
  if (/^You talk with the person/.test(prompt)) {
    const { facts, question, earlier } = JSON.parse(input);
    does(uses("Grep", { pattern: "default" }));
    does();
    return answer({ answer: "About " + facts.project + ": " + (facts.fix_in_progress ? "a fix for issue " + facts.fix_in_progress.issue + " is running" : "no fix is running") + ", file " + (facts.open_file?.path ?? "none") + ", " + earlier.length + " earlier. See \`src/app.py\`." });
  }
  if (process.argv.includes("--restricted") && process.env.STUCK && !process.argv.includes("--resume") && !JSON.parse(input).hint) return answer({ solved: false, cause: "", summary: "The cause is not clear." });
  if (process.argv.includes("--restricted")) {
    const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
    const session = process.argv.findIndex(value => value === "--resume" || value === "--session-id");
    appendFileSync(${JSON.stringify(join(home, "asked"))}, JSON.stringify([...process.argv.slice(session, session + 2), /was stopped while you worked/.test(input)]) + "\\n");
    // A project other than click only shows that fixes stay apart.
    if (!process.cwd().endsWith("click")) {
      const folder = require("node:fs").readdirSync("src")[0], file = "src/" + folder + "/__init__.py";
      does(uses("Edit", { file_path: process.cwd() + "/" + file }));
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15_000);
      appendFileSync(file, "\\nFIXED = True\\n");
      return answer({ solved: true, cause: "A missing value", summary: "Adds the missing value." });
    }
    does(uses("Grep", { pattern: "resolve_color_default" }));
    does({ type: "text", text: "The default is read in one place, so I start there." }, uses("Read", { file_path: process.cwd() + "/src/click/globals.py" }));
    does(uses("Edit", { file_path: process.cwd() + "/src/click/globals.py" }));
    const code = readFileSync("src/click/globals.py", "utf8");
    // The first try breaks the file, to see that the real tests catch it.
    writeFileSync("src/click/globals.py", process.argv.includes("--resume") ? code.replace("def broken(:\\n", "") + "\\nFIXED = True\\n" : code + "def broken(:\\n");
    if (process.env.SLOW && !process.argv.includes("--resume")) {
      does({ type: "text", text: "Now I check the callers." });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
    }
    if (process.argv.includes("--resume")) writeFileSync("src/click/exceptions.py", readFileSync("src/click/exceptions.py", "utf8") + "\\nEXTRA = True\\n");
    return answer({ solved: true, cause: "A missing value", summary: "Adds the missing value." });
  }
  const issues = JSON.parse(input).issues.map((item, index) => ({ id: item.id, ease: 10 - index % 10, wanted: 10 - index % 7, ready: true, ai_rule: "none", reason: "A small, clear change." }));
  console.log(JSON.stringify(${signedIn} ? { type: "result", is_error: false, structured_output: { issues }, usage, total_cost_usd: 0.004 } : { is_error: true, result: "Not logged in" }));
});`);
  chmodSync(join(bin, "claude"), 0o755);
};
claude(false);

/** GitHub as the app sees it: a signed-in gh, answers for one person, and folders on this computer in place of its Git server. */
export async function github(repo) {
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho pretend-token\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const mine = join(home, "hub/tester", `${repo.split("/")[1]}.git`);
  execFileSync("git", ["clone", "--quiet", "--bare", "--filter=blob:none", `https://github.com/${repo}.git`, mine]);
  writeFileSync(join(home, ".gitconfig"), `[url "${mine}"]\n\tinsteadOf = https://github.com/tester/${repo.split("/")[1]}.git\n`);
  await app.evaluate(({ net }, repo) => {
    const real = net.fetch.bind(net), sent = globalThis.sent = [];
    const person = { login: "tester", id: 7, name: "Test Person" };
    const day = days => new Date(Date.now() - days * 86_400_000).toISOString();
    const pull = (number, title, state, more = {}) => ({
      number, title, state, isDraft: false, updatedAt: day(2), mergedAt: state === "MERGED" ? day(4) : null, closedAt: null, reviewDecision: null, repository: { nameWithOwner: repo },
      comments: { nodes: [] }, reviews: { nodes: [] }, commits: { nodes: [{ commit: { committedDate: day(6), statusCheckRollup: { state: "SUCCESS" } } }] }, ...more,
    });
    const pulls = [
      pull(31, "Quote cells that hold tabs", "OPEN", { comments: { nodes: [{ author: { login: "maintainer", __typename: "User" }, authorAssociation: "MEMBER", bodyText: "Could you also add this to the changelog?", createdAt: day(1) }] } }),
      pull(28, "Fix the default in the help text", "OPEN", { commits: { nodes: [{ commit: { committedDate: day(3), statusCheckRollup: { state: "PENDING" } } }] } }),
      pull(19, "Correct the install guide", "MERGED"), pull(17, "Show the file name in errors", "MERGED"),
    ];
    const models = [["open/model-one", "Open Model One", "0", true], ["paid/model-two", "Paid Model Two", "0.000001", false]].map(([id, name, prompt, is_open_weight]) =>
      ({ id, name, is_open_weight, context_length: 200_000, supported_parameters: ["tools"], endpoints: ["/api/v1/messages"], pricing: { prompt, completion: prompt } }));
    net.fetch = async (url, options = {}) => {
      const { host, pathname } = new URL(url), key = options.headers?.Authorization;
      const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
      if (host === "openrouter.ai") return pathname.endsWith("/key") ? answer({ data: {} }, key.endsWith("good") ? 200 : 401) : answer({ data: models });
      if (host !== "api.github.com") return real(url, options);
      if (options.method === "POST" && pathname !== "/graphql") sent.push({ pathname, ...JSON.parse(options.body) });
      if (pathname === "/user") return answer(person);
      if (pathname === "/graphql") return answer({ data: { search: { nodes: pulls } } });
      if (pathname === "/search/issues") return answer({ items: [] });
      if (pathname.endsWith("/forks")) return answer({ full_name: `tester/${repo.split("/")[1]}` });
      if (pathname.endsWith("/pulls") && options.method === "POST") {
        pulls.unshift(pull(42, JSON.parse(options.body).title, "OPEN", { updatedAt: day(0) }));
        return answer({ number: 42 }, 201);
      }
      if (pathname.endsWith("/pulls")) return answer([]);
      if (pathname.endsWith("/timeline")) return answer(globalThis.rival ? [{ event: "cross-referenced", source: { issue: { number: 77, title: "The same fix", state: "open", body: `Fixes #${pathname.split("/").at(-2)}`, user: { login: "rival" }, pull_request: {} } } }] : []);
      if (pathname.includes("/issues/")) return answer({ state: "open" });
      return answer({ default_branch: "main", archived: false });
    };
  }, repo);
  return mine;
}

const shots = process.env.SHOTS;
const problems = [];
export let app, page;
/** Opens the app. After it was stopped, this opens it again with everything it had saved. */
export async function openApp() {
  app = await _electron.launch({
    executablePath: electron,
    args: [".", `--user-data-dir=${join(home, "data")}`, ...(process.getuid?.() === 0 ? ["--no-sandbox"] : [])],
    env: { ...process.env, HOME: home, SHELL: "/bin/sh" },
  });
  page = await app.firstWindow();
  page.on("console", entry => { if (["error", "warning"].includes(entry.type())) problems.push(entry.text()); });
  page.on("pageerror", error => problems.push(error.message));
}
await openApp();
export const shot = async name => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };

export const field = name => page.getByLabel(name, { exact: true }).filter({ visible: true });
export const nav = name => page.getByRole("navigation").getByRole("button", { name, exact: true }).click();
export const terminalShows = text => page.waitForFunction(words => document.querySelector(".screen:not([hidden]) .xterm-rows")?.textContent.includes(words), text);
export const PASSWORD = "a calm river at noon";
export const unlock = async password => {
  await field("Password").fill(password);
  await page.getByRole("button", { name: "Unlock" }).click();
};

/** Runs one whole-app test, and fails it when the page logged an error or could leave the app. */
export async function check(steps, leave) {
  try {
    await page.getByRole("heading", { name: "Create your account" }).waitFor();
    await steps();
    await page.evaluate(() => { location.href = "https://example.com"; });
    await page.waitForTimeout(300);
    assert.match(page.url(), /^app:/);
    assert.deepEqual(problems, []);
    await leave?.();
  } catch (error) {
    await shot(`failed-${process.pid}`).catch(() => {});
    console.error(problems);
    throw error;
  } finally {
    await app.close().catch(() => {});
  }
}

/** Fills the first two pages and returns the recovery code. */
export async function register() {
  await field("Your name").fill("Test Person");
  await field("Password").fill(PASSWORD);
  await field("Password again").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("I have saved it somewhere safe").check();
  await page.getByRole("button", { name: "Open the app" }).click();
}

/** Adding a project checks its issues, without pressing anything else. */
export async function checked() {
  const end = Date.now() + 90_000;
  while (await page.evaluate(() => window.contributions.state().then(({ checking }) => checking))) {
    assert.ok(Date.now() < end, "the check takes too long");
    await page.waitForTimeout(200);
  }
}

export async function addProject(repo = "pallets/click") {
  await field("GitHub project").fill(`https://github.com/${repo}`);
  await page.keyboard.press("Enter");
  await page.getByText(`${repo} was added.`).first().waitFor();
  await checked();
}
