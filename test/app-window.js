import assert from "node:assert/strict";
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
  if (/last check/.test(prompt)) return answer({ ok: true, problems: [], title: "Fix it", text: "Fixes the issue. AI (Claude Code) was used." });
  if (process.argv.includes("--restricted")) {
    const { readFileSync, writeFileSync } = require("node:fs");
    does(uses("Grep", { pattern: "resolve_color_default" }));
    does({ type: "text", text: "The default is read in one place, so I start there." }, uses("Read", { file_path: process.cwd() + "/src/click/globals.py" }));
    does(uses("Edit", { file_path: process.cwd() + "/src/click/globals.py" }));
    const code = readFileSync("src/click/globals.py", "utf8");
    // The first try breaks the file, to see that the real tests catch it.
    writeFileSync("src/click/globals.py", process.argv.includes("--resume") ? code.replace("def broken(:\\n", "") + "\\nFIXED = True\\n" : code + "def broken(:\\n");
    if (process.argv.includes("--resume")) writeFileSync("src/click/exceptions.py", readFileSync("src/click/exceptions.py", "utf8") + "\\nEXTRA = True\\n");
    return answer({ solved: true, cause: "A missing value", summary: "Adds the missing value." });
  }
  const issues = JSON.parse(input).map((item, index) => ({ id: item.id, ease: 10 - index % 10, ready: true, ai_rule: "none", reason: "A small, clear change." }));
  console.log(JSON.stringify(${signedIn} ? { is_error: false, structured_output: { issues } } : { is_error: true, result: "Not logged in" }));
});`);
  chmodSync(join(bin, "claude"), 0o755);
};
claude(false);

const shots = process.env.SHOTS;
export const app = await _electron.launch({
  executablePath: electron,
  args: [".", `--user-data-dir=${join(home, "data")}`, ...(process.getuid?.() === 0 ? ["--no-sandbox"] : [])],
  env: { ...process.env, HOME: home, SHELL: "/bin/sh" },
});
export const page = await app.firstWindow();
const problems = [];
page.on("console", entry => { if (["error", "warning"].includes(entry.type())) problems.push(entry.text()); });
page.on("pageerror", error => problems.push(error.message));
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

export async function addProject() {
  await field("GitHub project").fill("https://github.com/pallets/click");
  await page.keyboard.press("Enter");
  await page.getByText("Project added.").waitFor();
}
