// Needs Docker. An issue that Claude cannot solve gets a hint and is tried again.
import assert from "node:assert/strict";

process.env.STUCK = "1";
const { addProject, check, claude, nav, page, register, shot } = await import("./app-window.js");

await check(async () => {
  await register();
  claude(true);
  await addProject();
  await page.getByText(/issues are ready to fix/).waitFor({ timeout: 90_000 });
  await nav("Issues");
  await page.locator("#issue-list").getByRole("button", { name: "Open" }).first().click();
  await page.getByRole("button", { name: "Write the fix" }).click();
  await page.getByText("Claude could not solve it. The cause is not clear.").waitFor({ timeout: 200_000 });
  const box = page.getByLabel("A hint for Claude");
  await box.fill("The default is read in src/click/globals.py");
  await box.press("Home");
  await page.evaluate(() => window.contributions.setSetting("lockAfter", 30));
  await page.waitForTimeout(300);
  await page.keyboard.type("Look: ");
  assert.equal(await box.inputValue(), "Look: The default is read in src/click/globals.py", "an update does not disturb the typing");
  await shot("25-hint");
  await page.getByRole("button", { name: "Try again" }).click();
  await page.locator(".part").first().waitFor({ timeout: 200_000 });
  assert.equal(await page.getByLabel("What should be different").inputValue(), "Look: The default is read in src/click/globals.py");

  const fixNow = () => page.evaluate(() => window.contributions.state().then(({ issues }) => issues.find(({ fix }) => fix?.commit)?.fix));
  const first = await fixNow();
  await page.getByRole("button", { name: "Approve fix" }).click();
  await page.getByRole("button", { name: "Write the pull request" }).waitFor();
  await page.getByLabel("What should be different").fill("");
  await page.getByRole("button", { name: "Redo fix" }).click();
  await page.getByText("The earlier fix is kept until a new one is ready").waitFor();
  await page.getByText("Writing it again gave no new fix").waitFor({ timeout: 200_000 });
  assert.deepEqual([(await fixNow()).commit, (await fixNow()).approved], [first.commit, true]);
  await page.locator(".part").first().waitFor();
  await page.getByLabel("What should be different").fill("Follow the changelog rule");
  await page.getByRole("button", { name: "Redo fix" }).scrollIntoViewIfNeeded();
  await shot("34-redo");
  await page.getByRole("button", { name: "Redo fix" }).click();
  await page.getByRole("button", { name: "Approve fix" }).waitFor({ timeout: 200_000 });
  assert.notEqual((await fixNow()).commit, first.commit);
});
console.log("Hint test passed");
