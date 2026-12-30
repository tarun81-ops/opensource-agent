import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { addProject, app, check, claude, github, home, nav, page, PASSWORD, register, shot, unlock } from "./app-window.js";

await check(async () => {
  await register();
  claude(true);
  await addProject();
  await page.getByRole("button", { name: "Check for new issues" }).click();
  await page.getByText(/issues are ready to fix/).waitFor({ timeout: 90_000 });

  const openIssue = async index => {
    await nav("Issues");
    await page.locator("#issue-list").getByRole("button", { name: "Open" }).nth(index).click();
  };
  const write = () => page.getByRole("button", { name: "Write the fix" }).click();
  await openIssue(0);
  await write();
  await page.locator("#issue .steps .now").waitFor();
  await page.locator(".feed .read", { hasText: "src/click/globals.py" }).first().waitFor({ timeout: 120_000 });
  await shot("15-live-writing");
  await page.locator(".live .output pre", { hasText: "SyntaxError" }).waitFor({ timeout: 60_000 });
  await shot("15-live-testing");
  assert.match(await page.locator(".live .numbers").textContent(), /Files changed1Tokens[\d,]{5,}API price\$0\.0\d/);
  await nav("Home");
  await page.getByRole("heading", { name: "Working now" }).waitFor();
  await shot("16-working");
  // The fix goes on while the app is locked.
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await unlock(PASSWORD);
  await page.getByRole("button", { name: /Review fix|See why/ }).waitFor({ timeout: 200_000 });
  await shot("17-needs-you");
  await page.getByRole("button", { name: "Review fix" }).click();
  await page.locator(".part").first().waitFor();
  assert.equal(await page.locator(".part").count(), 2);
  await shot("18-review");
  await page.getByText("How it went").click();
  await page.locator("#review .feed .edit").first().waitFor();
  await shot("18-how-it-went");
  await page.getByText("How it went").click();
  await page.locator(".part").first().getByRole("button", { name: "Reject" }).click();
  await page.locator(".part").last().getByRole("button", { name: "Keep" }).click();
  await shot("19-review-parts");
  await page.getByRole("button", { name: "Test the parts I kept" }).click();
  await page.getByText("You left out 1 part of the first version").waitFor({ timeout: 200_000 });
  await page.locator(".part").first().waitFor();
  assert.equal(await page.locator(".part").count(), 1);
  assert.ok(!existsSync(join(home, "Contributions/pallets/click")), "a fix never touches the person's own folder");
  await page.getByRole("button", { name: "Approve fix" }).click();
  await page.getByText("You can read and change the text").waitFor();

  const mine = await github("pallets/click");
  await page.getByRole("button", { name: "Write the pull request" }).click();
  await page.getByLabel("Title").fill("Keep the default colour");
  await page.getByLabel("Description").fill("It works now.");
  await page.getByRole("button", { name: "Open pull request" }).click();
  await page.getByText("Say in the description that AI was used").waitFor();
  await page.getByLabel("Description").fill("The default is kept now. AI (Claude Code) was used.");
  await shot("20-pull-request-text");
  await page.getByRole("button", { name: "Open pull request" }).click();
  await page.getByRole("heading", { name: "Waiting for you" }).waitFor({ timeout: 60_000 });
  await page.getByText("Keep the default colour").waitFor();
  await page.waitForTimeout(1200);
  await shot("21-pull-requests");
  const sent = await app.evaluate(() => globalThis.sent);
  assert.deepEqual(sent.map(({ pathname }) => pathname), ["/repos/pallets/click/forks", "/repos/pallets/click/pulls"]);
  assert.match(sent[1].head, /^tester:fix\/issue-\d+-/);
  const branch = sent[1].head.slice("tester:".length);
  assert.equal(execFileSync("git", ["log", "-1", "--format=%an <%ae> %s", branch], { cwd: mine, encoding: "utf8" }).trim(), "Test Person <7+tester@users.noreply.github.com> Keep the default colour");

  await nav("Usage");
  await page.getByText("1 check for new issues").waitFor();
  await page.waitForTimeout(1200);
  assert.match(await page.locator("#usage-body").textContent(), /fix1tokens[\d.]+Kat API prices\$0\.\d\d/);
  await shot("22-usage");

  await nav("Settings");
  await page.getByLabel(/^OpenRouter key/).check();
  await page.getByLabel("API key").fill(`sk-or-v1-${"a".repeat(30)}wrong`);
  await page.getByRole("button", { name: "Choose a model" }).click();
  await page.getByLabel(/^Model, or words/).fill("open free");
  await page.locator("#matches button").click();
  await page.getByRole("button", { name: "Save and use OpenRouter" }).click();
  await page.getByText("OpenRouter does not accept this key").waitFor();
  await page.getByLabel("API key").fill(`sk-or-v1-${"a".repeat(30)}good`);
  await page.getByRole("button", { name: "Save and use OpenRouter" }).click();
  await page.getByText("The key works. Fixes use Open Model One from now on.").waitFor();
  assert.ok(!JSON.stringify(await page.evaluate(() => window.contributions.state())).includes("sk-or-"), "the key never comes back to the window");
  await shot("23-openrouter");
  await page.getByLabel(/^Claude login/).check();
  await page.getByText("Fixes use your Claude login").waitFor();
  await page.locator("#setups li", { hasText: "pallets/click" }).waitFor({ timeout: 60_000 });
  await page.getByText(/GB used in Docker/).waitFor();
  await page.getByText("Storage", { exact: true }).scrollIntoViewIfNeeded();
  await shot("23-storage");
  await page.getByLabel("Limit").selectOption("50");
  await page.getByText("The limit is 50 GB").waitFor({ timeout: 60_000 });
  await page.getByLabel("Colours").selectOption("light");
  await nav("Home");
  await page.waitForTimeout(900);
  await shot("24-home-light");
  await nav("Settings");
  await page.getByLabel("Colours").selectOption("dark");

  await openIssue(1);
  await write();
  // A fix that was sent does not hold up the next one. Quit in the middle of it.
  await page.getByText("Running the project's tests").first().waitFor({ timeout: 120_000 });
}, async () => {
  await app.evaluate(({ app: running }) => { setTimeout(() => running.quit(), 0); });
  await new Promise(resolve => app.process().once("exit", resolve));
  const left = spawnSync("docker", ["ps", "-a", "--filter", "name=contributions-", "--format", "{{.Names}}"], { encoding: "utf8" });
  assert.equal(left.stdout, "", "quitting stops the container");
});
console.log("Fix test passed");
