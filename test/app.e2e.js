import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import electron from "electron";
import { _electron } from "playwright-core";

const home = mkdtempSync(join(tmpdir(), "contributions-app-"));
const bin = join(home, "bin");
mkdirSync(bin);
if (existsSync(join(homedir(), ".pki"))) symlinkSync(join(homedir(), ".pki"), join(home, ".pki"));
writeFileSync(join(home, ".profile"), `export PATH="${bin}:$PATH"\n`);
const claude = (signedIn) => {
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
const prompt = process.argv[process.argv.indexOf("--system-prompt") + 1];
const answer = output => { console.log(JSON.stringify({ is_error: false, structured_output: output })); process.exit(); };
let input = ""; process.stdin.on("data", part => input += part).on("end", () => {
  if (/own unit tests/.test(prompt)) return answer({ possible: true, reason: "", image: "python:3.13-slim", install: "true", test: "python -m compileall -q src" });
  if (/last check/.test(prompt)) return answer({ ok: true, problems: [], title: "Fix it", text: "Fixes the issue. AI (Claude Code) was used." });
  if (process.argv.includes("--restricted")) {
    const { readFileSync, writeFileSync } = require("node:fs");
    const code = readFileSync("src/click/globals.py", "utf8");
    // The first try breaks the file, to see that the real tests catch it.
    writeFileSync("src/click/globals.py", process.argv.includes("--resume") ? code.replace("def broken(:\\n", "") + "\\nFIXED = True\\n" : code + "def broken(:\\n");
    return answer({ solved: true, cause: "A missing value", summary: "Adds the missing value." });
  }
  const issues = JSON.parse(input).map((item, index) => ({ id: item.id, ease: 10 - index % 10, ready: true, ai_rule: "none", reason: "A small, clear change." }));
  console.log(JSON.stringify(${signedIn} ? { is_error: false, structured_output: { issues } } : { is_error: true, result: "Not logged in" }));
});`);
  chmodSync(join(bin, "claude"), 0o755);
};
claude(false);

const docker = spawnSync("docker", ["info"]).status === 0;
if (!docker) console.log("Docker is not running, so writing a fix is not tested");
const shots = process.env.SHOTS;
const app = await _electron.launch({
  executablePath: electron,
  args: [".", `--user-data-dir=${join(home, "data")}`, ...(process.getuid?.() === 0 ? ["--no-sandbox"] : [])],
  env: { ...process.env, HOME: home, SHELL: "/bin/sh" },
});
const page = await app.firstWindow();
const problems = [];
page.on("console", entry => { if (["error", "warning"].includes(entry.type())) problems.push(entry.text()); });
page.on("pageerror", error => problems.push(error.message));
const shot = async name => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };

try {
  await page.getByRole("button", { name: "Start" }).waitFor();
  await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent.trim());
  await shot("1-empty");

  assert.deepEqual(await page.evaluate(() => [typeof require, typeof process]), ["undefined", "undefined"]);

  await page.getByLabel("Add repo").fill("not a repo");
  await page.keyboard.press("Enter");
  await page.getByText("Use a GitHub link or owner/name").waitFor();
  await page.getByLabel("Add repo").fill("https://github.com/pallets/click");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "pallets/click", exact: true }).waitFor();

  await page.getByRole("button", { name: "Start" }).click();
  await page.getByText("Claude Code is not signed in").waitFor({ timeout: 90_000 });
  assert.ok(await page.locator(".row").count() > 0, "issues stay visible when Claude is signed out");

  claude(true);
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByText(/issues are ready to fix/).waitFor({ timeout: 90_000 });
  await page.locator(".row").first().click();
  await page.getByText("Easy, ready to fix").waitFor();
  await shot("2-issues");

  await page.locator("aside").getByRole("button", { name: "Open project" }).click();
  await page.getByLabel("File name").waitFor({ timeout: 120_000 });
  await page.getByLabel("File name").fill("src click core.py");
  await shot("3-open-file");
  await page.keyboard.press("Enter");
  await page.getByRole("tab", { name: "core.py" }).waitFor();
  await page.locator("#code .view-line").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("# edited\n");
  const saved = join(home, "Contributions/pallets/click/src/click/core.py");
  await page.waitForTimeout(1200);
  assert.match(readFileSync(saved, "utf8"), /^# edited\n/);

  await page.locator("#terminal .screen:not([hidden]) .xterm-screen").click();
  await page.keyboard.type("git status --short && pwd && touch from-terminal\n");
  await page.waitForFunction(() => document.querySelector(".screen:not([hidden]) .xterm-rows").textContent.includes("M src/click/core.py"));
  await page.waitForTimeout(500);
  assert.ok(existsSync(join(home, "Contributions/pallets/click/from-terminal")));
  await page.getByRole("button", { name: "Show changes" }).click();
  await page.locator("#diff .view-line").first().waitFor();
  await page.waitForTimeout(800);
  await shot("4-changes");

  const bom = join(home, "Contributions/pallets/click/bom.txt");
  writeFileSync(bom, "\ufeffone\r\ntwo\r\n");
  await page.getByRole("button", { name: "Open file" }).click();
  await page.getByLabel("File name").fill("bom.txt");
  await page.keyboard.press("Enter");
  await page.getByRole("tab", { name: "bom.txt" }).waitFor();
  await page.getByRole("button", { name: "Show changes" }).click();
  await page.locator("#code .view-line").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("zero ");
  await page.waitForTimeout(1200);
  assert.equal(readFileSync(bom, "utf8"), "\ufeffzero one\r\ntwo\r\n");

  writeFileSync(bom, "changed elsewhere\n");
  await page.keyboard.type("lost? ");
  await page.getByText(/bom.txt was not saved/).waitFor();
  let asked = "";
  page.once("dialog", dialog => { asked = dialog.message(); dialog.dismiss(); });
  await page.getByRole("button", { name: "Close bom.txt" }).click();
  assert.match(asked, /lose the edits/);
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Close bom.txt" }).click();
  await page.getByRole("tab", { name: "bom.txt" }).waitFor({ state: "detached" });
  assert.equal(readFileSync(bom, "utf8"), "changed elsewhere\n");

  await page.locator("#terminal .screen:not([hidden]) .xterm-screen").click();
  await page.keyboard.type("exit\n");
  await page.waitForFunction(() => document.querySelector(".screen:not([hidden]) .xterm-rows").textContent.includes("The terminal ended"));
  await page.keyboard.press("Enter");
  await page.keyboard.type("echo back-$((40+2))\n");
  await page.waitForFunction(() => document.querySelector(".screen:not([hidden]) .xterm-rows").textContent.includes("back-42"));

  const focused = () => page.evaluate(() => document.activeElement.closest("header, nav, #editor, #terminal, aside")?.id || document.activeElement.closest("header, nav, aside")?.tagName);
  assert.equal(await focused(), "terminal");
  await page.keyboard.press("F6");
  assert.equal(await focused(), "issue");
  await page.keyboard.press("F6");
  await page.keyboard.press("F6");
  assert.equal(await focused(), "NAV");

  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(400);
  await shot("5-dark");

  await page.locator("aside").getByRole("button", { name: "Skip" }).click();
  await page.getByText("You skipped this issue.").waitFor();
  await page.getByRole("button", { name: "Bring back" }).click();
  await page.getByText("Easy, ready to fix").waitFor();

  if (docker) {
    await page.locator("aside").getByRole("button", { name: "They agreed, fix it" }).click();
    await page.getByText(/Fix ready to read|No fix this time/).waitFor({ timeout: 200_000 });
    await page.getByText("Fix ready to read").waitFor({ timeout: 2000 });
    await page.getByRole("button", { name: "src/click/globals.py" }).click();
    await page.getByRole("tab", { name: "globals.py (fix)" }).waitFor();
    await page.locator("#diff .view-line", { hasText: "FIXED" }).first().waitFor();
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForTimeout(800);
    await shot("6-fix");
    await page.locator("#diff .view-line", { hasText: "FIXED" }).first().click();
    await page.keyboard.type("typed");
    assert.equal(await page.locator("#diff .view-line", { hasText: "typed" }).count(), 0, "a fix is read-only here");
    assert.ok(!readFileSync(join(home, "Contributions/pallets/click/src/click/globals.py"), "utf8").includes("FIXED"), "the person's own copy is untouched");
    await page.locator(".row").nth(1).click();
    await page.locator("aside").getByRole("button", { name: "They agreed, fix it" }).click();
    await page.getByText("Finish the other fix for this project first").waitFor();
    await page.getByRole("button", { name: "Copy a comment to ask first" }).click();
    await page.getByText("Copied. Paste it on GitHub").waitFor();

    // Quit in the middle of the next one, just after an edit.
    await page.locator(".row").first().click();
    await page.locator("aside").getByRole("button", { name: "Skip" }).click();
    await page.locator(".row").nth(1).click();
    await page.locator("aside").getByRole("button", { name: "They agreed, fix it" }).click();
    await page.getByText(/Installing what the tests need|Running the tests before/).waitFor({ timeout: 120_000 });
  }

  await page.evaluate(() => { location.href = "https://example.com"; });
  await page.waitForTimeout(300);
  assert.match(page.url(), /^app:/);

  assert.deepEqual(problems, []);
  if (docker) {
    await app.evaluate(({ app: running }) => { setTimeout(() => running.quit(), 0); });
    await new Promise(resolve => app.process().once("exit", resolve));
    const left = spawnSync("docker", ["ps", "-a", "--filter", "name=contributions-", "--format", "{{.Names}}"], { encoding: "utf8" });
    assert.equal(left.stdout, "", "quitting stops the container");
  }
  console.log("App test passed");
} catch (error) {
  await shot("failed").catch(() => {});
  console.error(problems);
  throw error;
} finally {
  await app.close().catch(() => {});
}
