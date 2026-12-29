import "monaco-editor/features/register.all.js";
import "monaco-editor/basic-languages/monaco.contribution.js";
import * as monaco from "monaco-editor/editor/editor.api.js";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { $, api, attempt, make, redraw, tell } from "./dom.js";

const FOLDER_LIMIT = 500;
let project = null, file = null, repos = [], listing = { all: [], changed: [] };
const files = new Map(), screens = new Map(), openFolders = new Set();

const dark = matchMedia("(prefers-color-scheme: dark)");
const colour = name => {
  const canvas = make("canvas", { width: 1, height: 1 }).getContext("2d");
  canvas.fillStyle = getComputedStyle($(name)).backgroundColor;
  canvas.fillRect(0, 0, 1, 1);
  return `#${[...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map(part => part.toString(16).padStart(2, "0")).join("")}`;
};
const mono = getComputedStyle(document.documentElement).getPropertyValue("--mono");
const terminalTheme = () => dark.matches
  ? { background: colour("terminal"), foreground: "#e8edea", cursor: "#e8edea", selectionBackground: "#ffffff33" }
  : { background: colour("terminal"), foreground: "#17201b", cursor: "#17201b", selectionBackground: "#00000022", yellow: "#7a4a00", brightYellow: "#7a4a00", white: "#56625b", brightWhite: "#17201b", green: "#1d5c45", brightGreen: "#1d5c45" };

function applyTheme() {
  const page = colour("probe");
  monaco.editor.defineTheme("app", {
    base: dark.matches ? "vs-dark" : "vs", inherit: true, rules: [],
    colors: {
      "diffEditor.insertedLineBackground": dark.matches ? "#1d342880" : "#e4f3ea", "diffEditor.removedLineBackground": dark.matches ? "#40211d80" : "#fbe9e6",
      "diffEditor.insertedTextBackground": "#00000000", "diffEditor.removedTextBackground": "#00000000",
      "editor.background": page, "editorGutter.background": page, "editor.lineHighlightBorder": "#00000000" },
  });
  monaco.editor.setTheme("app");
  for (const { terminal } of screens.values()) terminal.options.theme = terminalTheme();
}

self.MonacoEnvironment = { getWorker: () => new Worker("editor.worker.js", { type: "module" }) };
const look = {
  automaticLayout: true, fontFamily: mono, fontSize: 13.5, lineHeight: 24, minimap: { enabled: false }, scrollBeyondLastLine: false,
  overviewRulerLanes: 0, padding: { top: 14 }, renderLineHighlight: "none", links: false, unicodeHighlight: { invisibleCharacters: true, ambiguousCharacters: true },
};
document.body.append(make("div", { id: "probe", hidden: true, style: "background: var(--sheet)" }));
applyTheme();
dark.addEventListener("change", applyTheme);
const editor = monaco.editor.create($("code-view"), { ...look, ariaLabel: "Code editor" });
const diff = monaco.editor.createDiffEditor($("diff"), { ...look, renderSideBySide: false, renderOverviewRuler: false, hideUnchangedRegions: { enabled: true } });

const edited = item => item.model.getValue() !== item.saved;
const keyOf = (repo, path) => `${repo}\n${path}`;

async function save(key) {
  const item = files.get(key);
  if (!item) return;
  clearTimeout(item.timer);
  item.timer = undefined;
  if (item.conflict || !edited(item)) return;
  const { disk, saved } = item;
  item.saved = item.model.getValue();
  item.disk = item.model.getValue(undefined, true);
  // Saves run one after another, so each one can check what the last one wrote.
  item.saving = (item.saving ?? Promise.resolve()).then(() => api.saveFile(item.repo, item.path, item.disk, disk)).catch(error => {
    Object.assign(item, { disk, saved, conflict: true });
    tell(`${item.path} was not saved. ${error.message}. Copy your edits, then close the file and open it again.`, true);
  });
  await item.saving;
}

async function openFile(repo, path, at) {
  const key = keyOf(repo, path);
  if (!files.has(key)) {
    const content = await attempt(() => api.readFile(repo, path));
    if (!content || files.has(key)) return;
    const uri = monaco.Uri.from({ scheme: "project", authority: repo.replace("/", "."), path: `/${path}` });
    const original = monaco.editor.createModel(content.original, undefined, uri.with({ scheme: "original" }));
    const model = monaco.editor.createModel(content.text, undefined, uri);
    const item = { repo, path, model, original, saved: model.getValue(), disk: content.text };
    model.onDidChangeContent(() => {
      clearTimeout(item.timer);
      item.timer = setTimeout(save, 600, key);
      $("changes").hidden = model.getValue() === original.getValue();
    });
    files.set(key, item);
  }
  await showFile(key);
  if (!at) return;
  editor.setSelection(new monaco.Range(at.line, at.column, at.line, at.column + at.length));
  editor.revealLineInCenter(at.line);
  editor.focus();
}

async function reread(key) {
  const item = files.get(key);
  if (!item || item.timer || item.conflict || edited(item)) return;
  const before = item.disk;
  const content = await api.readFile(item.repo, item.path).catch(() => null);
  if (!content || item.disk !== before || edited(item) || content.text === before) return;
  item.disk = content.text;
  item.model.setValue(content.text);
  item.saved = item.model.getValue();
}

async function showFile(key) {
  if (file && files.has(file)) files.get(file).view = editor.saveViewState();
  file = key;
  drawTabs();
  drawEditor();
  drawTree();
  await reread(key);
}

async function closeFile(key) {
  await save(key);
  const item = files.get(key);
  if (!item || (edited(item) && !confirm(`Close ${item.path} and lose the edits that were not saved?`))) return;
  const keys = [...files.keys()];
  const next = keys[keys.indexOf(key) + 1] ?? keys[keys.indexOf(key) - 1] ?? null;
  if (file === key) {
    file = next;
    drawEditor();
  }
  files.delete(key);
  if ($("message").textContent.startsWith(`${item.path} was not saved`)) tell("");
  item.model.dispose();
  item.original.dispose();
  drawTabs();
}

function drawTabs() {
  $("tabs").replaceChildren(...[...files].map(([key, item]) => make("div", { className: "tab" },
    make("button", {
      title: `${item.repo}/${item.path}`, onclick: () => showFile(key), tabIndex: key === file ? 0 : -1,
      attributes: { role: "tab", "aria-selected": String(key === file) },
    }, item.path.split("/").at(-1)),
    make("button", { className: "close", onclick: () => closeFile(key), attributes: { "aria-label": `Close ${item.path}` } }, "×"))));
}

function drawEditor() {
  const item = files.get(file);
  const changed = Boolean(item) && item.model.getValue() !== item.original.getValue();
  const compare = changed && $("changes").getAttribute("aria-pressed") === "true";
  $("changes").hidden = !changed;
  $("find").hidden = !project;
  $("hint").hidden = Boolean(item);
  $("hint").textContent = project ? "Choose a file on the left to read or edit it." : repos.length ? "Choose a project above to see its code." : "Add a project on the Issues page to see its code here.";
  $("code-view").hidden = !item || compare;
  $("diff").hidden = !compare;
  diff.setModel(compare ? { original: item.original, modified: item.model } : null);
  editor.setModel(item?.model ?? null);
  if (item?.view) editor.restoreViewState(item.view);
}

async function refreshFiles() {
  if (!project) return;
  const repo = project;
  const listed = await api.files(repo).catch(() => null);
  if (!listed || repo !== project) return;
  listing = listed;
  drawTree();
}

function drawProjects() {
  $("project").replaceChildren(make("option", { value: "", disabled: true }, repos.length ? "Choose a project" : "No projects yet"), ...repos.map(name => make("option", { value: name }, name)));
  $("project").value = project ?? "";
  $("project").disabled = !repos.length;
}

/** Only open folders are drawn, so large projects stay quick. */
function drawTree() {
  const changed = new Set(listing.changed), current = files.get(file);
  const rows = [];
  const add = (paths, start, depth) => {
    const folders = new Map(), here = [];
    for (const path of paths) {
      const end = path.indexOf("/", start);
      if (end < 0) here.push(path);
      else {
        const name = path.slice(0, end);
        if (!folders.has(name)) folders.set(name, []);
        folders.get(name).push(path);
      }
    }
    const style = `padding-left: ${12 + depth * 16}px`;
    for (const [folder, inside] of [...folders].slice(0, FOLDER_LIMIT)) {
      const isOpen = openFolders.has(folder);
      rows.push(make("button", { type: "button", key: `${folder}/`, className: "folder", style, title: folder, attributes: { "aria-expanded": String(isOpen) }, onclick: () => {
        isOpen ? openFolders.delete(folder) : openFolders.add(folder);
        drawTree();
      } }, folder.slice(start)));
      if (isOpen) add(inside, folder.length + 1, depth + 1);
    }
    for (const path of here.slice(0, FOLDER_LIMIT)) {
      const item = make("button", { type: "button", key: path, style, title: path, onclick: () => openFile(project, path) }, path.slice(start), changed.has(path) && make("span", { className: "quiet" }, "changed"));
      if (current?.repo === project && current.path === path) item.setAttribute("aria-current", "true");
      rows.push(item);
    }
    const left = Math.max(0, folders.size - FOLDER_LIMIT) + Math.max(0, here.length - FOLDER_LIMIT);
    if (left) rows.push(make("p", { className: "quiet", style }, `${left} more. Press Ctrl + P to find a file.`));
  };
  add([...new Set([...listing.all, ...listing.changed])].sort(), 0, 0);
  redraw($("tree"), ...rows);
}

function stepThrough(place) {
  place.addEventListener("keydown", event => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const all = [...place.querySelectorAll("button")];
    const next = all[all.indexOf(event.target) + (event.key === "ArrowDown" ? 1 : -1)];
    if (!next || !all.includes(event.target)) return;
    event.preventDefault();
    next.focus();
  });
}

export async function openProject(repo) {
  $("download").textContent = `Opening ${repo}. A large project can take a few minutes the first time.`;
  $("project").value = repo;
  const listed = await attempt(() => api.openProject(repo));
  $("download").textContent = "";
  if (listed && repos.includes(repo)) {
    if (project !== repo) {
      openFolders.clear();
      $("results").replaceChildren();
      $("found").textContent = "";
    }
    project = repo;
    listing = listed;
    showTerminal(repo);
  }
  drawProjects();
  drawTree();
  drawEditor();
}

function showSide(name) {
  $("tree").hidden = name !== "files";
  $("search").hidden = name !== "search";
  $("show-files").setAttribute("aria-pressed", String(name === "files"));
  $("show-search").setAttribute("aria-pressed", String(name === "search"));
  if (name === "search") $("words").select();
  else refreshFiles();
}

let searches = 0, searchTimer;
async function search() {
  clearTimeout(searchTimer);
  const turn = ++searches, words = $("words").value, repo = project;
  if (!repo || !words.trim()) {
    $("found").textContent = repo ? "" : "Choose a project first.";
    return $("results").replaceChildren();
  }
  await saveAll();
  const { matches, more } = await api.search(repo, words, $("exact").checked).catch(error => ({ matches: [], more: error.message }));
  if (turn !== searches) return;
  const paths = Map.groupBy(matches, match => match.path);
  $("found").textContent = typeof more === "string" ? more : !matches.length ? "Nothing was found."
    : `${more ? "The first " : ""}${matches.length} ${matches.length === 1 ? "match" : "matches"} in ${paths.size} ${paths.size === 1 ? "file" : "files"}`;
  $("results").replaceChildren(...[...paths].flatMap(([path, found]) => [make("h3", { title: path }, path), ...found.map(match => {
    const at = $("exact").checked ? match.text.indexOf(words.trim()) : match.text.toLowerCase().indexOf(words.trim().toLowerCase());
    const marked = at < 0 ? [match.text] : [match.text.slice(Math.max(0, at - 24), at), make("mark", {}, match.text.slice(at, at + words.trim().length)), match.text.slice(at + words.trim().length)];
    return make("button", { type: "button", title: `${path}, line ${match.line}`, onclick: () => openFile(repo, path, { ...match, length: words.length }) }, make("span", { className: "number" }, String(match.line)), make("code", {}, ...marked));
  })]));
}

function drawMatches() {
  const words = $("query").value.toLowerCase().split(/\s+/).filter(Boolean);
  const changed = new Set(listing.changed);
  const matches = [...listing.changed, ...listing.all.filter(path => !changed.has(path))]
    .filter(path => words.every(word => path.toLowerCase().includes(word)))
    .sort((a, b) => words.length ? a.length - b.length : 0)
    .slice(0, 50);
  $("matches").replaceChildren(...matches.map(path => make("li", {}, make("button", {
    onclick: () => { $("finder").close(); openFile(project, path); },
  }, path, ...(changed.has(path) ? [make("span", { className: "quiet" }, "  changed")] : [])))));
  if (!matches.length) $("matches").append(make("li", {}, make("p", { className: "quiet" }, "No files match")));
}
function openFinder() {
  $("query").value = "";
  drawMatches();
  if (!$("finder").open) $("finder").showModal();
}
$("query").addEventListener("input", drawMatches);
$("query").addEventListener("keydown", event => {
  if (event.key === "Enter") {
    // Otherwise the same key press also activates whatever gets the focus back.
    event.preventDefault();
    $("matches").querySelector("button")?.click();
  }
  if (event.key === "ArrowDown") { event.preventDefault(); $("matches").querySelector("button")?.focus(); }
});
$("matches").addEventListener("keydown", event => {
  const move = { ArrowDown: "nextElementSibling", ArrowUp: "previousElementSibling" }[event.key];
  if (!move) return;
  event.preventDefault();
  (event.target.closest("li")[move]?.querySelector("button") ?? (move === "previousElementSibling" ? $("query") : event.target)).focus();
});
$("finder").addEventListener("click", event => { if (event.target === $("finder")) $("finder").close(); });

function showTerminal(key) {
  if (!screens.has(key)) {
    const holder = make("div", { className: "screen" });
    $("screens").append(holder);
    const terminal = new Terminal({ fontFamily: mono, fontSize: 13, lineHeight: 1.35, minimumContrastRatio: 4.5, theme: terminalTheme() });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(holder);
    terminal.onData(text => {
      const screen = screens.get(key);
      if (!screen.ended) return api.typeInTerminal(key, text);
      screen.ended = false;
      terminal.reset();
      attempt(() => api.openTerminal(key, terminal.cols, terminal.rows));
    });
    terminal.onResize(({ cols, rows }) => api.resizeTerminal(key, cols, rows));
    screens.set(key, { holder, terminal, fit });
  }
  for (const [name, { holder }] of screens) holder.hidden = name !== key;
  const { terminal, fit } = screens.get(key);
  fit.fit();
  $("where").textContent = key;
  if (!screens.get(key).ended) attempt(() => api.openTerminal(key, terminal.cols, terminal.rows));
}
new ResizeObserver(() => {
  for (const { holder, fit } of screens.values()) if (!holder.hidden) fit.fit();
}).observe($("screens"));

function forgetScreen(key) {
  const screen = screens.get(key);
  if (!screen) return;
  const visible = !screen.holder.hidden;
  screens.delete(key);
  screen.terminal.dispose();
  screen.holder.remove();
  if (visible) showTerminal("");
}

api.on("terminal", (key, text) => screens.get(key)?.terminal.write(text));
api.on("terminalClosed", key => {
  const screen = screens.get(key);
  if (!screen) return;
  screen.ended = true;
  screen.terminal.write("\r\nThe terminal ended. Press any key to start a new one.\r\n");
});

export function setRepos(names) {
  if (String(names) === String(repos)) return;
  repos = names;
  for (const key of [...screens.keys()]) if (key && !names.includes(key)) forgetScreen(key);
  for (const [key, item] of [...files]) if (!names.includes(item.repo)) closeFile(key);
  if (project && !names.includes(project)) {
    project = null;
    listing = { all: [], changed: [] };
    showTerminal("");
  }
  drawProjects();
  drawTree();
  drawEditor();
}

export const saveAll = () => Promise.all([...files.keys()].map(save));

/** A terminal needs its real size, so it opens when the page is first seen. */
export function enterWorkspace() {
  if (!screens.size) showTerminal(project ?? "");
  drawProjects();
  drawEditor();
  refreshFiles();
}

/** Returns true when the key was one of the workspace's own. */
export function workspaceKey(event) {
  const key = event.key.toLowerCase();
  if (event.shiftKey && key === "f") showSide("search");
  else if (key === "p" && !event.shiftKey && project) $("find").click();
  else if (key === "s" && !event.shiftKey) file && save(file);
  else return false;
  return true;
}

$("project").addEventListener("change", () => openProject($("project").value));
$("show-files").addEventListener("click", () => showSide("files"));
$("show-search").addEventListener("click", () => showSide("search"));
$("search").addEventListener("submit", event => { event.preventDefault(); search(); });
$("words").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, 300); });
$("exact").addEventListener("change", search);
stepThrough($("tree"));
stepThrough($("results"));
$("find").addEventListener("click", async () => {
  await refreshFiles();
  openFinder();
});
$("changes").addEventListener("click", () => {
  $("changes").setAttribute("aria-pressed", String($("changes").getAttribute("aria-pressed") !== "true"));
  drawEditor();
});
$("tabs").addEventListener("keydown", event => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step || event.target.getAttribute("role") !== "tab") return;
  const keys = [...files.keys()];
  showFile(keys[(keys.indexOf(file) + step + keys.length) % keys.length]);
  $("tabs").querySelector("[aria-selected=true]").focus();
});
addEventListener("focus", () => {
  if ($("app").hidden) return;
  if (file) reread(file);
  if (!$("workspace").hidden) refreshFiles();
});
addEventListener("blur", saveAll);
addEventListener("beforeunload", saveAll);
