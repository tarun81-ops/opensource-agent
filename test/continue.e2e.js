// Needs Docker. The app is stopped in the middle of a fix, as in a power cut, and goes on after it is opened again.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

process.env.SLOW = "1";
const { addProject, check, claude, home, nav, openApp, PASSWORD, register, shot, unlock } = await import("./app-window.js");
const window = await import("./app-window.js");
const real = execFileSync("which", ["docker"], { encoding: "utf8" }).trim(), off = join(home, "docker-off");
writeFileSync(join(home, "bin/docker"), `#!/bin/sh\n[ -e "${off}" ] && exit 1\nexec ${real} "$@"\n`);
chmodSync(join(home, "bin/docker"), 0o755);

await check(async () => {
  await register();
  claude(true);
  await addProject();
  await window.page.getByRole("button", { name: "Check for new issues" }).click();
  await window.page.getByText(/issues are ready to fix/).waitFor({ timeout: 90_000 });
  await nav("Issues");
  await window.page.locator("#issue-list").getByRole("button", { name: "Open" }).first().click();
  await window.page.getByRole("button", { name: "Write the fix" }).click();
  await window.page.locator(".feed", { hasText: "Now I check the callers." }).waitFor({ timeout: 200_000 });
  const gone = new Promise(resolve => window.app.process().once("exit", resolve));
  window.app.process().kill("SIGKILL");
  await gone;
  spawnSync("pkill", ["-KILL", "-f", join(home, "bin/claude")]);

  writeFileSync(off, "");
  await openApp();
  await unlock(PASSWORD);
  await window.page.locator("#home-lead", { hasText: "Start Docker Desktop, and the stopped fix continues by itself." }).waitFor({ timeout: 30_000 });
  await window.page.getByRole("heading", { name: "A fix is waiting" }).waitFor();
  await window.page.waitForTimeout(900);
  await shot("26-waiting-for-docker");
  rmSync(off);
  await window.page.getByRole("button", { name: "Watch" }).click({ timeout: 60_000 });
  await window.page.locator(".feed", { hasText: "Claude continues the fix where it stopped" }).waitFor({ timeout: 60_000 });
  await shot("27-continues");
  await window.page.locator(".part").first().waitFor({ timeout: 200_000 });
  const asked = readFileSync(join(home, "asked"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(asked.map(([how, , continued]) => [how, continued]), [["--session-id", false], ["--resume", true]]);
  assert.equal(asked[0][1], asked[1][1], "it is the same conversation");

  // A pause by the person stays a pause, also after the app was closed.
  window.page.once("dialog", dialog => dialog.accept());
  await window.page.getByRole("button", { name: "Discard" }).click();
  const first = async () => {
    await nav("Issues");
    await window.page.locator("#issue-list").getByRole("button", { name: "Open" }).first().click();
  };
  await first();
  await window.page.getByRole("button", { name: "Write the fix" }).click();
  await window.page.locator(".feed", { hasText: "Now I check the callers." }).waitFor({ timeout: 200_000 });
  await window.page.getByRole("button", { name: "Pause" }).click();
  await window.page.getByRole("button", { name: "Continue the fix" }).waitFor();
  await window.page.getByRole("button", { name: "Start again" }).scrollIntoViewIfNeeded();
  await window.page.waitForTimeout(900);
  await shot("28-paused");
  await window.app.close();
  await openApp();
  await unlock(PASSWORD);
  await window.page.waitForTimeout(1500);
  assert.equal(await window.page.evaluate(() => window.contributions.state().then(({ issues }) => issues.some(({ status }) => ["solving", "waiting"].includes(status)))), false);
  await first();
  await window.page.getByRole("button", { name: "Continue the fix" }).click();
  await window.page.locator(".part").first().waitFor({ timeout: 200_000 });
});
console.log("Continue test passed");
