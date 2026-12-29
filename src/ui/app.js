import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./style.css";
import { $, api, attempt } from "./dom.js";
import { closeGate, openGate } from "./gate.js";
import { draw, go, setUpPages } from "./pages.js";
import { enterWorkspace, openProject, saveAll, setRepos, workspaceKey } from "./workspace.js";

let entered = false;

function show(next) {
  setRepos(next.repos.map(repo => repo.name));
  draw(next);
}

async function enter() {
  show(await api.state());
  $("app").hidden = false;
  if (!entered) go("home");
  entered = true;
}

async function lock() {
  if ($("app").hidden) return;
  await saveAll();
  await api.lock();
}

async function openInWorkspace(repo) {
  go("workspace");
  await openProject(repo);
}

setUpPages({ openProject: openInWorkspace });
new MutationObserver(() => { if (!$("workspace").hidden) enterWorkspace(); }).observe($("workspace"), { attributeFilter: ["hidden"] });
$("lock").addEventListener("click", () => attempt(lock));
api.on("state", show);
api.on("locking", () => attempt(lock));
api.on("locked", closeGate);

addEventListener("keydown", event => {
  if ($("app").hidden || !(event.metaKey || event.ctrlKey) || event.altKey || event.target.closest?.("#terminal") || document.querySelector("dialog[open]")) return;
  if (event.key.toLowerCase() === "l" && !event.shiftKey) {
    event.preventDefault();
    attempt(lock);
  } else if (!$("workspace").hidden && workspaceKey(event)) event.preventDefault();
}, true);

/** The editor and terminal both use Tab themselves, so F6 is the way out of them. */
addEventListener("keydown", event => {
  if (event.key !== "F6" || $("app").hidden || document.querySelector("dialog[open]")) return;
  event.preventDefault();
  event.stopPropagation();
  const areas = [...document.querySelectorAll("nav, #app section.page:not([hidden]), #workspace > header, #side, #bar, #editor, #terminal")];
  const step = event.shiftKey ? -1 : 1;
  const start = areas.findIndex(area => area.contains(document.activeElement));
  for (let moved = 1; moved <= areas.length; moved++) {
    const area = areas[(start + step * moved + areas.length * 2) % areas.length];
    const target = [...area.querySelectorAll("textarea, button:not([disabled]), input, select, .native-edit-context")]
      .find(item => item.tabIndex >= 0 && item.checkVisibility({ visibilityProperty: true }));
    if (target) return target.focus();
  }
}, true);

await openGate(enter);
