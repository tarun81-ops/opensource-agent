import assert from "node:assert/strict";
import { app, check, field, nav, page, register, terminalShows } from "./app-window.js";

const LINK = "https://github.com/someone/click";
const paste = process.platform === "darwin" ? "Meta+V" : "Control+V";
const copy = text => app.evaluate(({ clipboard }, words) => clipboard.writeText(words), text);

/** Right-clicks and picks from the system's own menu, which a page cannot see. */
async function choose(place, label) {
  await app.evaluate(({ Menu }) => {
    globalThis.shown = null;
    Menu.prototype.popup = function () { globalThis.shown = this; };
  });
  await place.click({ button: "right" });
  await page.waitForTimeout(300);
  return app.evaluate(({ BrowserWindow }, name) => {
    const item = globalThis.shown?.items.find(one => one.label === name);
    if (!item) throw new Error(`The menu has no ${name}`);
    const window = BrowserWindow.getAllWindows()[0];
    item.click({}, window, window.webContents);
  }, label);
}
const holds = (box, text) => page.waitForFunction(([id, words]) => document.getElementById(id).value === words, [box, text], { timeout: 5000 });

await check(async () => {
  await register();
  await app.evaluate(({ net }) => {
    const real = net.fetch;
    net.fetch = async (url, options) => url.endsWith("/repos/someone/click") ? Response.json({ full_name: "someone/click", fork: true, source: { full_name: "pallets/click" } })
      : url.endsWith("/repos/no/project") ? new Response("{}", { status: 404 }) : real(url, options);
  });
  await field("GitHub project").fill("no/project");
  await page.keyboard.press("Enter");
  await page.getByText("GitHub has no public project no/project").waitFor();
  await copy(LINK);
  const box = field("GitHub project"), id = await box.getAttribute("id");
  await box.fill("");
  await box.click();
  await page.keyboard.press(paste);
  await holds(id, LINK);
  await box.fill("");
  await choose(box, "Paste");
  await holds(id, LINK);
  await page.keyboard.press("Enter");
  await page.getByText("someone/click is a copy of pallets/click").waitFor();
  assert.deepEqual(await page.evaluate(async () => (await window.contributions.state()).repos.map(({ name }) => name)), ["pallets/click"]);

  await nav("Workspace");
  await terminalShows("#");
  await copy("echo pasted-$((1+1))");
  await page.locator("#screens").click();
  await page.keyboard.press(paste);
  await page.keyboard.press("Enter");
  await terminalShows("pasted-2");
  await copy("echo again-$((2+2))");
  await choose(page.locator("#screens"), "Paste");
  await page.keyboard.press("Enter");
  await terminalShows("again-4");

  await page.locator(".screen:not([hidden]) .xterm-rows > div", { hasText: "again-4" }).first().dblclick({ force: true, position: { x: 12, y: 8 } });
  await copy("");
  await page.keyboard.press(paste.replace("V", "C"));
  await page.waitForTimeout(200);
  assert.match(await app.evaluate(({ clipboard }) => clipboard.readText()), /again/);
});
console.log("Paste test passed");
