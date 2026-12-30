import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./style.css";
import "./motion.css";
import { isDark, setTheme, theme } from "./theme.js";
import { chatAbout, forgetChats, reloadChat, setChatRepos, setUpChat, showChat } from "./chat.js";
import { Dial } from "./dial.js";
import { $, api, attempt } from "./dom.js";
import { closeGate, openGate } from "./gate.js";
import { moveSide, movePanel, resetLayout, toggleFocus, togglePanel, toggleSide } from "./layout.js";
import { draw, drawLive, go, setUpPages, state } from "./pages.js";
import { pick } from "./picker.js";
import { enterWorkspace, openProject, saveAll, setRepos, viewing, workspaceCommands, workspaceKey } from "./workspace.js";

let entered = false;

function show(next) {
  const names = next.repos.map(repo => repo.name);
  setRepos(names);
  setChatRepos(names);
  draw(next);
}

async function enter() {
  show(await api.state());
  $("app").hidden = false;
  reloadChat();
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
  chatAbout(repo);
  await openProject(repo);
}

const gateDial = new Dial();
$("gate-dial").append(gateDial.element);
gateDial.set({ done: true });
setTimeout(() => gateDial.wave(), 500);
setUpChat(viewing);
setUpPages({ openProject: openInWorkspace, chatAbout, askAbout: repo => { chatAbout(repo); showChat(true); } });
$("project").addEventListener("change", () => chatAbout($("project").value));
new MutationObserver(() => { if (!$("workspace").hidden) enterWorkspace(); }).observe($("workspace"), { attributeFilter: ["hidden"] });
$("lock").addEventListener("click", () => attempt(lock));
api.on("state", show);
api.on("live", drawLive);
api.on("locking", () => attempt(lock));
api.on("locked", () => { forgetChats(); closeGate(); });

function commands() {
  const here = !$("workspace").hidden;
  const there = work => () => { go("workspace"); work(); };
  return [
    ...(here ? workspaceCommands() : []),
    { text: "Show or hide the side bar", note: "Ctrl+B", run: there(toggleSide) },
    { text: "Show or hide the terminal", note: "Ctrl+J", run: there(togglePanel) },
    { text: "Move the side bar to the other side", run: there(moveSide) },
    { text: "Move the terminal to the right or the bottom", run: there(movePanel) },
    { text: "Focus mode on or off", run: there(toggleFocus) },
    { text: "Reset layout", run: there(resetLayout) },
    ...[["Home"], ["Issues"], ["Workspace"], ["Pull requests", "pulls"], ["Usage"], ["Settings"]].map(([name, id = name.toLowerCase()]) => ({ text: `Go to ${name}`, run: () => go(id) })),
    { text: `Use the ${isDark() ? "light" : "dark"} look`, run: () => { setTheme(isDark() ? "light" : "dark"); $("theme").value = theme; } },
    ...state.repos.map(({ name }) => ({ text: `Open ${name}`, note: "project", run: () => openInWorkspace(name) })),
    state.checking ? { text: "Pause checking", run: () => attempt(() => api.pause()) } : { text: "Check for new issues", run: () => attempt(() => api.start()) },
    { text: "Ask Claude", note: "Ctrl+I", run: () => showChat(true) },
    { text: "Lock the app", note: "Ctrl+L", run: () => attempt(lock) },
  ];
}

function command(event) {
  const key = event.key.toLowerCase(), here = !$("workspace").hidden;
  if (event.shiftKey && key === "p") {
    const all = commands();
    pick("Command", words => all.filter(({ text }) => words.every(word => text.toLowerCase().includes(word))));
  } else if (here && !event.shiftKey && (key === "j" || event.code === "Backquote")) togglePanel();
  // The shell in the terminal needs the other keys itself.
  else if (event.target.closest?.("#terminal")) return false;
  else if (key === "i" && !event.shiftKey) showChat();
  else if (key === "l" && !event.shiftKey) attempt(lock);
  else if (here && key === "b" && !event.shiftKey) toggleSide();
  else return here && workspaceKey(event);
  return true;
}

addEventListener("keydown", event => {
  if ($("app").hidden || !(event.metaKey || event.ctrlKey) || event.altKey || document.querySelector("dialog[open]") || !command(event)) return;
  event.preventDefault();
  event.stopPropagation();
}, true);

/** The editor and terminal both use Tab themselves, so F6 is the way out of them. */
addEventListener("keydown", event => {
  if (event.key !== "F6" || $("app").hidden || document.querySelector("dialog[open]")) return;
  event.preventDefault();
  event.stopPropagation();
  const areas = [...document.querySelectorAll("nav, #app section.page:not([hidden]), #workspace > header, #side, #bar, #editor, #terminal, #chat")];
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
