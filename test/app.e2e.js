import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, check, claude, field, home, nav, page, PASSWORD, shot, terminalShows, unlock } from "./app-window.js";

const SECOND = "seven quiet lamps here";

await check(async () => {
  assert.deepEqual(await page.evaluate(() => [typeof require, typeof process]), ["undefined", "undefined"]);
  assert.match(await page.evaluate(() => window.contributions.addRepo("a/b").catch(error => error.message)), /locked/);
  await field("Your name").fill("Test Person");
  await field("Password").fill("short");
  await field("Password again").fill("short");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.locator("#register .error", { hasText: "12" }).waitFor();
  await shot("01-create-account");
  await field("Password").fill(PASSWORD);
  await field("Password again").fill("something else entirely");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByText("The two passwords are not the same").waitFor();
  await field("Password again").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Save your recovery code" }).waitFor();
  const code = await page.locator("#the-code").textContent();
  assert.match(code, /^([A-Z0-9]{4}[- ]){5}[A-Z0-9]{4}$/);
  assert.ok(await page.getByRole("button", { name: "Open the app" }).isDisabled());
  await shot("02-recovery-code");
  await page.getByLabel("I have saved it somewhere safe").check();
  await page.getByRole("button", { name: "Open the app" }).click();
  await page.getByRole("heading", { name: "Add your first project" }).waitFor();
  assert.equal(await page.locator("#the-code").textContent(), "", "the code does not stay in the page");
  await shot("03-first-run");

  await field("GitHub project").fill("not a repo");
  await page.keyboard.press("Enter");
  await page.getByText("Use a GitHub link or owner/name").waitFor();
  await field("GitHub project").fill("https://github.com/pallets/click");
  await page.keyboard.press("Enter");
  await page.getByText("Claude Code is not signed in").waitFor({ timeout: 90_000 });
  await nav("Issues");
  assert.ok(await page.locator("#issue-list li").count() > 0, "issues stay visible when Claude is signed out");

  claude(true);
  await nav("Home");
  await page.getByRole("button", { name: "Check for new issues" }).click();
  await page.getByText(/issues are ready to fix/).waitFor({ timeout: 90_000 });
  await nav("Issues");
  await page.locator("#issues-lead", { hasText: /\d+ free issues? here\. GitHub has \d+ open: \d+ already/ }).waitFor();
  await page.locator("#check", { hasText: "Check for new issues" }).waitFor();
  await nav("Home");
  await shot("04-home");

  await page.keyboard.press("Control+l");
  await page.getByRole("heading", { name: "Welcome back, Test Person" }).waitFor();
  assert.ok(!await page.locator("#app").isVisible());
  assert.match(await page.evaluate(() => window.contributions.state().catch(error => error.message)), /locked/);
  await unlock("not the password");
  await page.locator("#sign-in .error").filter({ hasText: /./ }).waitFor();
  await shot("05-sign-in");
  await page.getByRole("button", { name: "Forgot your password?" }).click();
  await shot("06-forgot-password");
  await field("Recovery code").fill(code.toLowerCase());
  await field("New password").fill(SECOND);
  await field("New password again").fill(SECOND);
  await page.getByRole("button", { name: "Set new password" }).click();
  await page.getByRole("heading", { name: "Nothing needs you right now" }).waitFor();
  const onDisk = readFileSync(join(home, "data/contributions.dat"));
  assert.ok(!onDisk.includes("pallets") && !readFileSync(join(home, "data/account.json"), "utf8").includes(SECOND), "nothing readable is stored");

  await nav("Issues");
  await shot("07-issues");
  await page.locator("#issue-list").getByRole("button", { name: "Open" }).first().click();
  await page.getByRole("button", { name: "Write the fix" }).waitFor();
  await shot("08-issue");
  await page.getByRole("button", { name: "Set aside" }).click();
  await page.getByText("You set this issue aside.").waitFor();
  await page.getByRole("button", { name: "Bring back" }).click();
  await page.getByRole("button", { name: "Write the fix" }).waitFor();
  await page.getByRole("button", { name: "Show pallets/click" }).click();
  await page.locator("#issue-list li strong").first().click();
  await page.getByRole("button", { name: "Write the fix" }).waitFor();

  await page.locator("#issue").getByRole("button", { name: "Open project" }).click();
  await page.getByRole("button", { name: "src", exact: true }).click({ timeout: 120_000 });
  await page.getByRole("button", { name: "click", exact: true }).click();
  await page.locator("#tree").getByRole("button", { name: "core.py", exact: true }).click();
  await page.getByRole("tab", { name: "core.py" }).waitFor();
  await page.locator("#code-view .view-line").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("# edited\n");
  const saved = join(home, "Contributions/pallets/click/src/click/core.py");
  await page.waitForTimeout(1200);
  assert.match(readFileSync(saved, "utf8"), /^# edited\n/);

  await page.locator("#terminal .screen:not([hidden]) .xterm-screen").click();
  await page.keyboard.type("git status --short && pwd && touch from-terminal\n");
  await terminalShows("M src/click/core.py");
  await page.waitForTimeout(500);
  assert.ok(existsSync(join(home, "Contributions/pallets/click/from-terminal")));
  await shot("09-workspace");
  await page.getByRole("button", { name: "Show changes" }).click();
  await page.locator("#diff .view-line").first().waitFor();
  await page.waitForTimeout(800);
  await shot("10-changes");
  await page.getByRole("button", { name: "Show changes" }).click();

  await page.locator("#code-view .view-line").first().click();
  await page.keyboard.press("Control+Shift+F");
  await page.getByLabel("Search the project").fill("def push_context");
  await page.getByText(/^1 match in 1 file$/).waitFor();
  await shot("11-search");
  await page.locator("#results button").click();
  await page.getByRole("tab", { name: "globals.py" }).waitFor();
  await page.locator("#code-view .view-line", { hasText: "def push_context" }).waitFor();
  await page.keyboard.press("Control+Shift+F");
  await page.getByLabel("Search the project").fill("zz no such words zz");
  await page.getByText("Nothing was found.").waitFor();

  const bom = join(home, "Contributions/pallets/click/bom.txt");
  writeFileSync(bom, "\ufeffone\r\ntwo\r\n");
  await page.keyboard.press("Control+p");
  await page.getByLabel("File name").fill("bom.txt");
  await shot("12-open-file");
  await page.keyboard.press("Enter");
  await page.getByRole("tab", { name: "bom.txt" }).waitFor();
  await page.locator("#code-view .view-line").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("zero ");
  await page.waitForTimeout(1200);
  assert.equal(readFileSync(bom, "utf8"), "\ufeffzero one\r\ntwo\r\n");

  // Locking saves first, and everything is still open afterwards.
  await page.keyboard.type("last ");
  await page.keyboard.press("Control+l");
  await page.getByRole("heading", { name: /Welcome back/ }).waitFor();
  assert.equal(readFileSync(bom, "utf8"), "\ufeffzero last one\r\ntwo\r\n");
  await unlock(SECOND);
  await page.getByRole("tab", { name: "bom.txt" }).waitFor();

  await page.locator("#code-view .view-line").first().click();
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
  await terminalShows("The terminal ended");
  await page.keyboard.press("Enter");
  await page.keyboard.type("echo back-$((40+2))\n");
  await terminalShows("back-42");

  const focused = () => page.evaluate(() => {
    const area = document.activeElement.closest("nav, #workspace > header, #side, #bar, #editor, #terminal");
    return area?.id || area?.tagName;
  });
  assert.equal(await focused(), "terminal");
  const visited = [];
  for (let press = 0; press < 6; press++) {
    await page.keyboard.press("F6");
    visited.push(await focused());
  }
  assert.deepEqual(visited, ["NAV", "HEADER", "side", "bar", "editor", "terminal"]);

  await page.waitForTimeout(400);
  await shot("13-workspace-dark");
  // The computer going to sleep locks the app too.
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit("suspend"); });
  await page.getByRole("heading", { name: /Welcome back/ }).waitFor();
  await unlock(SECOND);
  await nav("Settings");
  await page.locator("#tools").getByText("Ready").first().waitFor();
  await shot("14-settings-dark");
  await page.getByLabel("Colours").focus();
  await page.keyboard.press("Space");
  await page.getByRole("option", { name: "Light" }).waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  assert.equal(await page.getByLabel("Colours").inputValue(), "light");
  await shot("15-settings");
  await page.getByLabel("Lock after").selectOption("60");
  await page.getByRole("switch").uncheck();
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await field("Current password").fill("wrong one entirely");
  await field("New password").fill(PASSWORD);
  await field("New password again").fill(PASSWORD);
  await page.getByRole("button", { name: "Change password" }).click();
  await page.locator("#password-dialog .error").filter({ hasText: /./ }).waitFor();
  await field("Current password").fill(SECOND);
  await page.getByRole("button", { name: "Change password" }).click();
  await page.getByText("Your password was changed").waitFor();
  await page.getByRole("button", { name: "Make new code" }).click();
  await field("Password").fill(PASSWORD);
  await page.locator("#code-dialog").getByRole("button", { name: "Make new code" }).click();
  await page.locator("#fresh-code").filter({ hasText: /-/ }).waitFor();
  await page.locator("#code-dialog").getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await page.getByRole("button", { name: "Forgot your password?" }).click();
  await field("Recovery code").fill(code);
  await field("New password").fill(SECOND);
  await field("New password again").fill(SECOND);
  await page.getByRole("button", { name: "Set new password" }).click();
  await page.getByText("That recovery code is not right").waitFor();
  await page.getByRole("button", { name: "Start again" }).click();
  await page.getByRole("button", { name: /Yes, clear everything/ }).click();
  await page.getByRole("heading", { name: "Create your account" }).waitFor();
  assert.ok(!existsSync(join(home, "data/contributions.dat")) && existsSync(saved), "only the app's own data is cleared");
});
console.log("App test passed");
