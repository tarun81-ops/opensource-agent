import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { addProject, app, check, claude, home, nav, page, PASSWORD, register, shot, unlock } from "./app-window.js";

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
  await page.getByRole("heading", { name: "Pull request text" }).waitFor();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(300);
  await shot("20-approved-dark");
  await page.emulateMedia({ colorScheme: "light" });

  await openIssue(1);
  await write();
  await page.getByText("Finish the other fix for this project first").waitFor();
  await openIssue(0);
  await page.getByRole("button", { name: "Set aside" }).click();
  // Quit in the middle of the next one.
  await openIssue(0);
  await write();
  await page.getByText(/Installing what the tests need|Running the tests before/).first().waitFor({ timeout: 120_000 });
}, async () => {
  await app.evaluate(({ app: running }) => { setTimeout(() => running.quit(), 0); });
  await new Promise(resolve => app.process().once("exit", resolve));
  const left = spawnSync("docker", ["ps", "-a", "--filter", "name=contributions-", "--format", "{{.Names}}"], { encoding: "utf8" });
  assert.equal(left.stdout, "", "quitting stops the container");
});
console.log("Fix test passed");
