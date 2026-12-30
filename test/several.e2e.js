// Needs Docker. Fixes in different projects run side by side, and each one can be watched and paused on its own.
import assert from "node:assert/strict";

process.env.SLOW = "1";
const { addProject, check, claude, nav, page, register, shot } = await import("./app-window.js");
const REPOS = ["pallets/click", "pytest-dev/pluggy", "pallets/jinja"];
const states = () => page.evaluate(() => window.contributions.state().then(({ issues, lives }) => ({
  busy: Object.fromEntries(issues.filter(({ status }) => ["solving", "waiting", "fixed", "stuck"].includes(status)).map(({ repo, status }) => [repo, status])), lives: lives.map(({ id }) => id.split("#")[0]).sort(),
})));

await check(async () => {
  await register();
  claude(true);
  await addProject();
  await nav("Issues");
  for (const repo of REPOS.slice(1)) {
    if (await page.locator("#repo").isHidden()) await page.getByRole("button", { name: "Add project" }).click();
    await page.locator("#repo").fill(repo);
    await page.keyboard.press("Enter");
    await page.locator("#projects").getByText(repo).waitFor();
  }
  await nav("Home");
  await page.getByRole("button", { name: "Check for new issues" }).click();
  await page.getByText(/issues are ready to fix/).waitFor({ timeout: 90_000 });
  await nav("Settings");
  await page.getByLabel("Projects at the same time").selectOption("2");

  const open = async repo => {
    await nav("Issues");
    await page.getByLabel("Show issues from").selectOption(repo);
    await page.locator("#issue-list li", { hasText: repo }).first().getByRole("button", { name: "Open" }).click();
  };
  for (const repo of REPOS) {
    await open(repo);
    await page.getByRole("button", { name: "Write the fix" }).click();
  }
  await page.getByText("Waiting for its turn. It starts by itself").waitFor();
  await nav("Home");
  await page.getByRole("heading", { name: "Writing 2 fixes" }).waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Check for new issues" }).waitFor();
  await page.locator("#home-lists li", { hasText: "pallets/click" }).filter({ hasText: "writing a fix" }).waitFor({ timeout: 200_000 });
  await page.waitForTimeout(900);
  await shot("29-several");
  assert.deepEqual((await states()).lives, REPOS.slice(0, 2));

  // Each project keeps its own files and terminal while the fixes run.
  const file = async (repo, path) => {
    await page.locator("#project").selectOption(repo);
    await page.locator("#where", { hasText: repo }).waitFor({ timeout: 90_000 });
    await page.locator("#tree").getByText(path).click();
    await page.getByRole("tab", { name: path }).waitFor();
  };
  await nav("Workspace");
  await file("pallets/click", "README.md");
  await file("pallets/jinja", "pyproject.toml");
  assert.deepEqual(await page.getByRole("tab").allTextContents(), ["pyproject.toml"]);
  await page.waitForTimeout(900);
  await shot("31-second-project");
  await page.locator("#project").selectOption("pallets/click");
  await page.getByRole("tab", { name: "README.md", selected: true }).waitFor();
  assert.equal(await page.locator("#where").textContent(), "pallets/click");

  // Each project has its own conversation with Claude, also while a fix runs there.
  const ask = async (question, answer) => {
    await page.getByLabel("Your question").fill(question);
    await page.keyboard.press("Enter");
    await page.locator("#chat-list .claude", { hasText: answer }).waitFor({ timeout: 30_000 });
  };
  await page.keyboard.press("Control+i");
  await ask("How is it going?", /About pallets\/click: a fix for issue \d+ is running, file README.md, 0 earlier/);
  await ask("And now?", "2 earlier");
  await page.waitForTimeout(900);
  await shot("32-chat");
  await page.locator("#project").selectOption("pallets/jinja");
  await page.getByText("Ask Claude about pallets/jinja").waitFor();
  assert.equal(await page.locator("#chat-list li").count(), 0, "another project has another conversation");
  await ask("What should I fix first?", /About pallets\/jinja: no fix is running/);
  await page.locator("#chat-repo").selectOption("pallets/click");
  assert.equal(await page.locator("#chat-list li").count(), 4);
  await nav("Home");
  await page.waitForTimeout(900);
  await shot("33-chat-home");
  await page.getByRole("button", { name: "Close the chat" }).click();
  await nav("Home");

  await page.locator("#home-lists li", { hasText: "pallets/click" }).getByRole("button", { name: "Watch" }).click();
  await page.locator(".feed", { hasText: "Now I check the callers." }).waitFor({ timeout: 60_000 });
  await page.locator("#issue").getByRole("button", { name: "Pause" }).click();
  await page.getByRole("button", { name: "Continue the fix" }).waitFor();
  await page.waitForFunction(() => window.contributions.state().then(({ lives }) => lives.some(({ id }) => id.startsWith("pallets/jinja"))), undefined, { timeout: 30_000 });
  assert.equal((await states()).busy["pallets/click"], undefined, "only that fix was paused");

  await nav("Home");
  await page.getByRole("heading", { name: "2 things need you" }).waitFor({ timeout: 200_000 });
  assert.deepEqual((await states()).busy, { "pytest-dev/pluggy": "fixed", "pallets/jinja": "fixed" });
  await page.waitForTimeout(900);
  await shot("30-both-done");
});
console.log("Several test passed");
