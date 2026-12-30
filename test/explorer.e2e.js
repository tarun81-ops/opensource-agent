import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addProject, app, check, home, nav, openApp, page, PASSWORD, register, shot, terminalShows, unlock } from "./app-window.js";

const folder = join(home, "Contributions/pallets/click");
const row = name => page.locator("#tree").getByRole("button", { name, exact: true });
const width = async id => Math.round((await page.locator(id).boundingBox()).width);
const height = async id => Math.round((await page.locator(id).boundingBox()).height);
const seen = id => page.locator(id).isVisible();
const command = async words => {
  await page.keyboard.press("Control+Shift+P");
  await page.getByLabel("Command", { exact: true }).fill(words);
  await page.keyboard.press("Enter");
};
const near = (size, wanted) => assert.ok(Math.abs(size - wanted) <= 2, `${size} is not close to ${wanted}`);
async function drag(id, x, y) {
  const box = await page.locator(id).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + x, box.y + box.height / 2 + y, { steps: 5 });
  await page.mouse.up();
}

await check(async () => {
  await register();
  await addProject();
  await nav("Workspace");
  await page.getByLabel("Project", { exact: true }).selectOption("pallets/click");
  await row("src").click({ timeout: 90_000 });

  await page.getByLabel("Project", { exact: true }).focus();
  await page.getByRole("button", { name: "New file" }).click();
  await page.getByLabel("File name").fill("notes/first idea.md");
  await page.keyboard.press("Enter");
  await page.getByRole("tab", { name: "first idea.md" }).waitFor();
  assert.ok(existsSync(join(folder, "notes/first idea.md")));
  await page.locator("#code-view").click();
  await page.keyboard.type("hello");
  await page.waitForTimeout(1000);
  await page.locator("#tree [title='notes/first idea.md'] .mark", { hasText: "U" }).waitFor();

  await row("notes").click({ button: "right" });
  await shot("30-explorer-menu");
  await page.getByRole("menuitem", { name: "New folder" }).click();
  await page.getByLabel("Folder name").fill("later");
  await page.keyboard.press("Enter");
  await page.locator("#tree [title='notes/later']").waitFor();

  await page.getByRole("button", { name: "New file" }).click();
  await page.getByLabel("File name").fill("bad:name");
  await page.keyboard.press("Enter");
  await page.getByText(/cannot be used as a name/).waitFor();
  await page.keyboard.press("Escape");
  await page.getByLabel("File name").waitFor({ state: "detached" });

  // Renaming a folder keeps its open file open, with unsaved typing saved first.
  await page.locator("#code-view").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" there");
  await page.locator("#tree [title='notes']").focus();
  await page.keyboard.press("F2");
  await page.getByLabel("New name for notes").fill("ideas");
  await shot("31-rename");
  await page.keyboard.press("Enter");
  await page.locator("#tree [title='ideas']").waitFor();
  assert.equal(readFileSync(join(folder, "ideas/first idea.md"), "utf8"), "hello there");
  await page.getByRole("tab", { name: "first idea.md" }).waitFor();
  await page.locator("#code-view").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("!");
  await page.waitForTimeout(1000);
  assert.equal(readFileSync(join(folder, "ideas/first idea.md"), "utf8"), "hello there!");
  assert.ok(!existsSync(join(folder, "notes")));

  // The test machine has no bin, so its place is taken by a folder.
  await app.evaluate(({ shell }) => {
    globalThis.trashed = [];
    shell.trashItem = async path => { globalThis.trashed.push(path); };
  });
  await page.locator("#tree [title='ideas']").focus();
  page.once("dialog", dialog => dialog.dismiss());
  await page.keyboard.press("Delete");
  assert.deepEqual(await app.evaluate(() => globalThis.trashed), []);
  page.once("dialog", dialog => dialog.accept());
  await page.keyboard.press("Delete");
  await page.getByRole("tab", { name: "first idea.md" }).waitFor({ state: "detached" });
  assert.deepEqual(await app.evaluate(() => globalThis.trashed), [join(folder, "ideas")]);
  renameSync(join(folder, "ideas"), join(home, "ideas"));
  await page.getByRole("button", { name: "Refresh" }).click();
  await page.locator("#tree [title='ideas']").waitFor({ state: "detached" });

  // Files made in the terminal show up by themselves.
  await page.locator("#terminal .screen:not([hidden]) .xterm-screen").click();
  await page.keyboard.type("touch made-here.txt && echo '# more' >> README.md\n");
  await row("made-here.txt Not in Git yet").waitFor();
  await page.locator("#tree [title='README.md'] .mark", { hasText: "M" }).waitFor();

  await page.keyboard.press("Control+j");
  assert.ok(!await seen("#terminal"));
  await page.keyboard.press("Control+`");
  await page.waitForTimeout(200);
  await page.keyboard.type("echo typed-$((1+1))\n");
  await terminalShows("typed-2");
  await row("README.md Changed").click();
  await page.keyboard.press("Control+b");
  assert.ok(!await seen("#side"));
  await page.keyboard.press("Control+b");

  const side = await width("#side"), terminal = await height("#terminal");
  await drag("#side-edge", 80, 0);
  near(await width("#side"), side + 80);
  await drag("#panel-edge", 0, -100);
  near(await height("#terminal"), terminal + 100);
  await drag("#side-edge", 5000, 0);
  assert.ok(await width("#editor") > 200, "the code never disappears");
  await page.locator("#side-edge").dblclick();
  assert.equal(await width("#side"), side);
  await page.locator("#side-edge").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await width("#side"), side + 20);

  await page.getByRole("button", { name: "Customize layout" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Side bar on the right" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Terminal on the right" }).click();
  await shot("32-layout-menu");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  const place = async id => (await page.locator(id).boundingBox()).x;
  assert.ok(await place("#editor") < await place("#terminal") && await place("#terminal") < await place("#side"));
  await drag("#panel-edge", -60, 0);
  near(await width("#terminal"), 480);
  await shot("33-all-on-the-right");

  await command("focus mode");
  await page.waitForTimeout(300);
  assert.ok(!await seen("nav") && !await seen("#side") && !await seen("#terminal") && await seen("#editor"));
  await shot("34-focus-mode");
  await command("go to home");
  assert.ok(await seen("nav"), "other pages keep their menu");
  await nav("Workspace");
  await command("focus mode");

  await page.keyboard.press("Control+Shift+P");
  await shot("35-commands");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  await shot("36-dark");

  // The arrangement is still there after the app is locked and the page loads again.
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].reload(); });
  await page.getByRole("heading", { name: /Welcome back/ }).waitFor();
  await unlock(PASSWORD);
  await nav("Workspace");
  await page.getByLabel("Project", { exact: true }).selectOption("pallets/click");
  await row("src").waitFor();
  assert.ok(await place("#terminal") < await place("#side"));
  await command("reset layout");
  assert.ok(await place("#side") < await place("#editor"));
  assert.equal(await width("#side"), side);

  // A project whose first check was cut off is checked when the app opens again.
  await nav("Issues");
  await page.getByRole("button", { name: "Add project" }).click();
  await page.locator("#repo").fill("pytest-dev/pluggy");
  await page.keyboard.press("Enter");
  await page.getByText("pytest-dev/pluggy was added.").first().waitFor();
  await app.close();
  await openApp();
  await unlock(PASSWORD);
  await nav("Issues");
  await page.locator("#projects li", { hasText: "pytest-dev/pluggy" }).getByText(/GitHub has \d+ open/).waitFor({ timeout: 60_000 });
});
console.log("Explorer test passed");
