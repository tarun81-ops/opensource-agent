import "monaco-editor/features/register.all.js";
import "monaco-editor/basic-languages/monaco.contribution.js";
import * as monaco from "monaco-editor/editor/editor.api.js";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { $, api, attempt, make, tell } from "./dom.js";
import { newEntry, setUpExplorer, showExplorer } from "./explorer.js";
import { showSidePanel } from "./layout.js";
import { pick } from "./picker.js";
import { isDark, onTheme } from "./theme.js";

const NOTHING = { all: [], changed: [], added: [], empty: [] };
let project = null, file = null, repos = [], listing = { ...NOTHING }, opening = 0;
const files = new Map(), screens = new Map();
/** The file that was shown last in each project. */
const last = new Map();

const colour = name => {
  const canvas = make("canvas", { width: 1, height: 1 }).getContext("2d");
  canvas.fillStyle = getComputedStyle($(name)).backgroundColor;
  canvas.fillRect(0, 0, 1, 1);
  return `#${[...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map(part => part.toString(16).padStart(2, "0")).join("")}`;
};
const mono = getComputedStyle(document.documentElement).getPropertyValue("--mono");
const terminalTheme = () => isDark()
  ? { background: colour("terminal"), foreground: "#f6f4f2", cursor: "#f6f4f2", selectionBackground: "#ffffff33" }
  : { background: colour("terminal"), foreground: "#1a1917", cursor: "#1a1917", selectionBackground: "#00000022", yellow: "#875000", brightYellow: "#875000", white: "#625f58", brightWhite: "#1a1917", green: "#0b6b46", brightGreen: "#0b6b46" };

function applyTheme() {
  const page = colour("probe");
  monaco.editor.defineTheme("app", {
    base: isDark() ? "vs-dark" : "vs", inherit: true, rules: [],
    colors: {
      "diffEditor.insertedLineBackground": isDark() ? "#17382a99" : "#dff3e6", "diffEditor.removedLineBackground": isDark() ? "#43201d99" : "#fbe5e1",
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
onTheme(applyTheme);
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
  refreshSoon();
}

async function load(repo, path) {
  const key = keyOf(repo, path);
  if (!files.has(key)) {
    const content = await attempt(() => api.readFile(repo, path));
    if (!content) return null;
    if (files.has(key)) return key;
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
  return key;
}

async function openFile(repo, path, at) {
  const key = await load(repo, path);
  if (!key) return;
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
  last.set(files.get(key).repo, key);
  drawTabs();
  drawEditor();
  drawTree();
  await reread(key);
}

function drop(key, item = files.get(key)) {
  if (file === key) {
    file = null;
    editor.setModel(null);
    diff.setModel(null);
  }
  files.delete(key);
  item.model.dispose();
  item.original.dispose();
}

async function closeFile(key) {
  await save(key);
  const item = files.get(key);
  if (!item || (edited(item) && !confirm(`Close ${item.path} and lose the edits that were not saved?`))) return;
  const keys = [...files.keys()].filter(other => files.get(other).repo === item.repo);
  const next = file === key ? keys[keys.indexOf(key) + 1] ?? keys[keys.indexOf(key) - 1] ?? null : file;
  if ($("message").textContent.startsWith(`${item.path} was not saved`)) tell("");
  drop(key);
  file = next;
  drawTabs();
  drawEditor();
  drawTree();
}

function drawTabs() {
  $("tabs").replaceChildren(...[...files].filter(([, item]) => item.repo === project).map(([key, item]) => make("div", { className: "tab" },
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

function drawTree() {
  const item = files.get(file);
  showExplorer({ repo: project, listing, current: item?.repo === project ? item.path : null });
}

let waiting, again = false;
function refreshSoon() {
  if (waiting) {
    again = true;
    return;
  }
  waiting = setTimeout(async () => {
    again = false;
    await refreshFiles();
    waiting = undefined;
    if (again) refreshSoon();
  }, 700);
}

/** The open files at a path or inside it. */
const under = path => [...files].filter(([, item]) => item.repo === project && (item.path === path || item.path.startsWith(`${path}/`)));

async function saveUnder(path) {
  await Promise.all(under(path).map(([key]) => save(key)));
  if (under(path).some(([, item]) => edited(item))) throw new Error("Save or close the changed files there first");
}

async function renameEntry(from, to) {
  const repo = project;
  await saveUnder(from);
  const moving = new Set(under(from).map(([key]) => key));
  await api.renameEntry(repo, from, to);
  const before = [...files], shown = file;
  if (moving.has(file)) drop(file);
  files.clear();
  for (const [key, item] of before) {
    if (!moving.has(key)) {
      files.set(key, item);
      continue;
    }
    drop(key, item);
    const next = await load(repo, to + item.path.slice(from.length));
    if (key === shown) file = next;
  }
  drawTabs();
  drawEditor();
}

async function removeEntry(path) {
  const repo = project;
  await saveUnder(path);
  await api.trashEntry(repo, path);
  for (const [key, item] of [...files]) if (item.repo === repo && (item.path === path || item.path.startsWith(`${path}/`))) await closeFile(key);
  await refreshFiles();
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

/** Each project keeps its own open files, place in the code and terminal, so going back to it goes on where it was. */
export async function openProject(repo) {
  const turn = ++opening;
  $("download").textContent = `Opening ${repo}. A large project can take a few minutes the first time.`;
  $("project").value = repo;
  const listed = await attempt(() => api.openProject(repo));
  // Another project was chosen while this one was downloading.
  if (turn !== opening) return;
  $("download").textContent = "";
  if (listed && repos.includes(repo)) {
    if (project !== repo) {
      $("results").replaceChildren();
      $("found").textContent = "";
      if (files.has(file)) files.get(file).view = editor.saveViewState();
      const before = last.get(repo);
      file = files.has(before) ? before : [...files].find(([, item]) => item.repo === repo)?.[0] ?? null;
    }
    project = repo;
    listing = listed;
    showTerminal(repo);
    if (file) reread(file);
  }
  drawProjects();
  drawTabs();
  drawTree();
  drawEditor();
}

export function showSide(name) {
  showSidePanel();
  $("explorer").hidden = name !== "files";
  $("search").hidden = name !== "search";
  $("show-files").setAttribute("aria-pressed", String(name === "files"));
  $("show-search").setAttribute("aria-pressed", String(name === "search"));
  if (name === "search") $("words").select();
  else {
    refreshFiles();
    ($("tree").querySelector("[aria-current], button") ?? $("show-files")).focus();
  }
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

async function findFile() {
  await refreshFiles();
  const changed = new Set(listing.changed), added = new Set(listing.added);
  const all = [...listing.changed, ...listing.all.filter(path => !changed.has(path))];
  pick("File name", words => all.filter(path => words.every(word => path.toLowerCase().includes(word)))
    .sort((a, b) => words.length ? a.length - b.length : 0)
    .map(path => ({ text: path, note: added.has(path) ? "new" : changed.has(path) ? "changed" : "", run: () => openFile(project, path) })));
}

function showChanges() {
  $("changes").setAttribute("aria-pressed", String($("changes").getAttribute("aria-pressed") !== "true"));
  drawEditor();
}

/** What the command search offers for the workspace. */
export const workspaceCommands = () => [
  ...(project ? [
    { text: "Open file", note: "Ctrl+P", run: findFile },
    { text: "New file", run: () => { showSide("files"); newEntry(false); } },
    { text: "New folder", run: () => { showSide("files"); newEntry(true); } },
    { text: "Search the project", note: "Ctrl+Shift+F", run: () => showSide("search") },
  ] : []),
  { text: "Show the Explorer", note: "Ctrl+Shift+E", run: () => showSide("files") },
  ...($("changes").hidden ? [] : [{ text: "Show or hide changes", run: showChanges }]),
];

function showTerminal(key) {
  if (!screens.has(key)) {
    const holder = make("div", { className: "screen" });
    $("screens").append(holder);
    const terminal = new Terminal({ fontFamily: mono, fontSize: 13, lineHeight: 1.35, minimumContrastRatio: 4.5, theme: terminalTheme() });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(holder);
    // The shell would get these keys as control characters, so the browser's own copy and paste is used instead.
    terminal.attachCustomKeyEventHandler(event => {
      const key = event.key.toLowerCase();
      return event.metaKey || event.altKey || !event.ctrlKey || !(key === "v" || (key === "c" && terminal.hasSelection()));
    });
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

api.on("terminal", (key, text) => {
  screens.get(key)?.terminal.write(text);
  // A command can make or change files, and the Explorer should show them.
  if (key === project && !$("workspace").hidden && !$("app").hidden) refreshSoon();
});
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
    listing = { ...NOTHING };
    showTerminal("");
  }
  drawProjects();
  drawTree();
  drawEditor();
}

/** The open file and what is selected in it, for a question about this project. */
export function viewing(repo) {
  const item = files.get(file);
  if (item?.repo !== repo || $("workspace").hidden) return;
  const range = $("code-view").hidden ? null : editor.getSelection();
  return { path: item.path, selection: range && item.model.getValueInRange(range) };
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
  else if (event.shiftKey && key === "e") showSide("files");
  else if (key === "p" && !event.shiftKey && project) findFile();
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
setUpExplorer({ open: path => openFile(project, path), refresh: refreshFiles, rename: renameEntry, remove: removeEntry });
stepThrough($("results"));
$("find").addEventListener("click", findFile);
$("changes").addEventListener("click", showChanges);
$("tabs").addEventListener("keydown", event => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step || event.target.getAttribute("role") !== "tab") return;
  const keys = [...files.keys()].filter(other => files.get(other).repo === item.repo);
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
