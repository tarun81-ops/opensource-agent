// Needs Docker. An issue that Claude cannot solve gets a hint and is tried again.
import assert from "node:assert/strict";

process.env.STUCK = "1";
const { addProject, check, claude, nav, page, register, shot } = await import("./app-window.js");

await check(async () => {
  await register();
  claude(true);
  await addProject();
  await page.getByRole("button", { name: "Check for new issues" }).click();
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
  assert.equal(await page.getByText("Look: The default").count(), 0);
});
console.log("Hint test passed");
