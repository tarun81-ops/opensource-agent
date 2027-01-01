// Needs Docker. A fix is deleted from the app, and another issue of the same project takes its place.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { addProject, check, claude, home, nav, page, register, shot } from "./app-window.js";

const REPO = "pallets/click";
const issues = () => page.evaluate(() => window.contributions.state().then(({ issues }) => issues));
const byId = async id => (await issues()).find(issue => issue.id === id);
const branches = () => execFileSync("git", ["branch", "--list", "fix/*", "--format=%(refname:short)"], { cwd: join(home, "data/copies", REPO), encoding: "utf8" }).split("\n").filter(Boolean);

await check(async () => {
  await register();
  claude(true);
  await addProject(REPO);
  await page.getByText(/issues are ready to fix/).waitFor({ timeout: 90_000 });
  const [first, second] = (await issues()).filter(({ status }) => status === "queued");
  const open = async ({ number }) => {
    await nav("Issues");
    await page.getByRole("button", { name: /^Free to fix/ }).click();
    await page.locator("#issue-list li", { hasText: `${REPO} #${number}.` }).getByRole("button", { name: "Open" }).click();
  };
  const start = page.getByRole("button", { name: "Write the fix" });
  const blocked = ({ number }) => page.locator("#issue").getByText(`${REPO} already has a fix, for #${number}`);

  await open(first);
  await start.click();
  await page.getByRole("button", { name: "Approve fix" }).waitFor({ timeout: 200_000 });
  await page.getByRole("button", { name: "Approve fix" }).click();
  await page.getByRole("button", { name: "Write the pull request" }).waitFor();
  await page.getByRole("button", { name: "Delete fix" }).scrollIntoViewIfNeeded();
  await shot("37-delete-approved");

  await open(second);
  await blocked(first).waitFor();
  assert.equal(await start.count(), 0, "no button that would only fail");
  await page.waitForTimeout(900);
  await shot("38-blocked");

  // Setting it aside keeps it, and bringing it back gives the same fix.
  const { fix } = await byId(first.id);
  await page.getByRole("button", { name: "Set it aside" }).click();
  await start.waitFor();
  await page.evaluate(id => window.contributions.setSkipped(id, false), first.id);
  await blocked(first).waitFor();
  assert.equal((await byId(first.id)).fix.commit, fix.commit);

  let asked;
  page.once("dialog", dialog => { asked = dialog.message(); dialog.dismiss(); });
  await page.getByRole("button", { name: "Delete that fix" }).click();
  assert.match(asked, new RegExp(`Delete the fix for ${REPO} #${first.number}\\?`));
  assert.equal((await byId(first.id)).status, "fixed", "nothing is deleted without a yes");
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Delete that fix" }).click();
  await start.waitFor();
  const deleted = await byId(first.id);
  assert.deepEqual([deleted.status, deleted.fix, deleted.begun], ["queued", undefined, false]);
  assert.deepEqual(branches(), []);

  // The other issue gets its fix, which then is the one in the way, also while it is being written.
  await start.click();
  await open(first);
  await blocked(second).waitFor();
  await page.getByRole("button", { name: "Pause it" }).waitFor();
  await page.waitForTimeout(900);
  await shot("39-blocked-by-running");
  await page.getByRole("button", { name: `Open #${second.number}` }).click();
  await page.getByRole("button", { name: "Approve fix" }).waitFor({ timeout: 200_000 });
  assert.deepEqual(branches(), [`fix/issue-${second.number}`]);

  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Delete fix" }).click();
  await page.getByText(`The fix for ${REPO} #${second.number} was deleted`).waitFor();
  await page.locator("#issue-list li").first().waitFor();
  assert.deepEqual(branches(), []);
});
console.log("Delete test passed");
