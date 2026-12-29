import "./style.css";
import "monaco-editor/features/register.all.js";
import "monaco-editor/basic-languages/monaco.contribution.js";
import * as monaco from "monaco-editor/editor/editor.api.js";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";

const api = window.contributions;
const $ = id => document.getElementById(id);
const SHOWN = 8;

const REASONS = {
  unrated: "This has not been rated yet. Press Start to rate it.",
  discuss: "The maintainers or the reporter need to say more before anyone writes code.",
  by_hand: "This project bans AI contributions, so the app writes no fix for it. You can write one yourself.",
  check_ai_rule: "This project’s rule about AI is not clear. Read its guide or ask the maintainers first.",
  skipped: "You skipped this issue.",
  waiting: "Waiting for its turn.",
  solving: "Claude is working on this. The line at the top shows the step.",
};
const GROUPS = [["discuss", "Needs discussion"], ["check_ai_rule", "AI rule unclear"], ["by_hand", "AI not allowed"], ["skipped", "Skipped"]];

let state = { repos: [], issues: [] };
let issueId = null;
let project = null;
let file = null;
const expanded = new Set();
const openGroups = new Set();
const files = new Map();
const screens = new Map();

function make(tag, props = {}, ...children) {
  const { attributes = {}, ...rest } = props;
  const element = Object.assign(document.createElement(tag), rest);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children);
  return element;
}

const LABELS = { waiting: "Waiting", solving: "Working", fixed: "Fixed", stuck: "Stuck" };
const HEADINGS = { fixed: "Fix ready to read", stuck: "No fix this time", waiting: "Next in line", solving: "Working on it" };
const WORK = ["fixed", "solving", "waiting", "stuck", "queued", "unrated"];
const askComment = "Hi, I would like to work on this issue. I plan to use an AI tool (Claude Code) to help write the change, and I will review and test it myself. Is it OK if I take it?";

const difficulty = issue => !issue.ease ? "Not rated" : issue.ease >= 8 ? "Easy" : issue.ease >= 4 ? "Medium" : "Hard";

function tell(text, isError = false) {
  $("message").textContent = $("message").title = text;
  $("message").classList.toggle("error", isError);
}

async function attempt(work) {
  try {
    return await work();
  } catch (error) {
    tell(error.message, true);
  }
}

function issueRow(issue) {
  const label = LABELS[issue.status] ?? difficulty(issue);
  const row = make("button", { className: "row", title: issue.title, onclick: () => chooseIssue(issue.id) },
    make("span", {}, issue.title), make("span", { className: label === "Easy" || label === "Fixed" ? "easy" : "" }, label));
  row.dataset.key = issue.id;
  if (issue.id === issueId) row.setAttribute("aria-current", "true");
  return row;
}

function repoBlock({ name, note }) {
  const issues = state.issues.filter(issue => issue.repo === name);
  const work = issues.filter(issue => WORK.includes(issue.status))
    .sort((a, b) => Math.min(WORK.indexOf(a.status), 4) - Math.min(WORK.indexOf(b.status), 4));
  const shown = expanded.has(name) ? work : work.slice(0, SHOWN);
  const open = make("button", { className: "open", title: `Open ${name}`, onclick: () => openProject(name) }, name);
  const remove = make("button", {
    className: "remove", title: "Remove from the list", onclick: () => attempt(() => api.removeRepo(name)),
    attributes: { "aria-label": `Remove ${name} from the list` },
  }, "×");
  open.dataset.key = `open ${name}`;
  remove.dataset.key = `remove ${name}`;
  const block = make("div", { className: "repo" }, make("div", { className: "repo-name" }, open, remove));
  if (note) block.append(make("p", { className: "error" }, note));
  else if (!issues.length) block.append(make("p", { className: "quiet" }, state.running ? "Waiting" : "No issues yet"));
  block.append(...shown.map(issueRow));
  if (work.length > shown.length) {
    const more = make("button", { className: "more", onclick: () => { expanded.add(name); drawRepos(); } }, `Show ${work.length - shown.length} more`);
    more.dataset.key = `more ${name}`;
    block.append(more);
  }
  for (const [status, title] of GROUPS) {
    const members = issues.filter(issue => issue.status === status);
    if (!members.length) continue;
    const key = `${status} ${name}`;
    const summary = make("summary", {}, `${title} (${members.length})`);
    summary.dataset.key = key;
    const details = make("details", { open: openGroups.has(key) }, summary, ...(openGroups.has(key) ? members.map(issueRow) : []));
    details.addEventListener("toggle", () => {
      if (details.open === openGroups.has(key)) return;
      details.open ? openGroups.add(key) : openGroups.delete(key);
      drawRepos();
    });
    block.append(details);
  }
  return block;
}

function drawRepos() {
  const focused = document.activeElement?.dataset?.key;
  $("repos").replaceChildren(...state.repos.map(repoBlock));
  if (focused) $("repos").querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
}

function fixParts({ id, repo, fix, gone }) {
  const parts = gone ? [make("p", { className: "error" }, "This issue has since been closed or taken by someone else.")] : [];
  if (fix?.files) parts.push(
    make("div", {}, make("h2", {}, "Changed files"), ...fix.files.map(path =>
      make("button", { className: "file", onclick: () => openFix(id, repo, path) }, path))),
    make("div", {}, make("h2", {}, "Tests passed"), make("p", { className: "command" }, fix.tests)));
  if (fix?.output) parts.push(make("details", {}, make("summary", {}, "Test output"), make("pre", { tabIndex: 0 }, fix.output)));
  return parts;
}

function startParts({ id, status }) {
  if (status !== "queued" && status !== "stuck") return [];
  const copy = make("button", { className: "outline", title: askComment, onclick: () => attempt(async () => {
    await navigator.clipboard.writeText(askComment);
    copy.textContent = "Copied. Paste it on GitHub";
  }) }, "Copy a comment to ask first");
  return [
    copy,
    make("button", { className: "primary", title: "Press this once a maintainer agrees, or if the project says there is no need to ask", onclick: () => attempt(() => api.fixIssue(id)) },
      status === "stuck" ? "Try again" : "They agreed, fix it"),
  ];
}

function drawIssue() {
  const issue = state.issues.find(item => item.id === issueId);
  if (!issue) {
    const text = state.repos.length ? "Choose an issue to read it here." : "Add a repo, then press Start to see its issues.";
    return $("issue").replaceChildren(make("p", { className: "quiet" }, text));
  }
  const skipped = issue.status === "skipped";
  const why = issue.status === "queued" ? issue.reason : issue.fix?.summary ?? issue.fix?.problem ?? REASONS[issue.status];
  const place = $("issue").querySelector(".body")?.scrollTop ?? 0;
  const same = $("issue").dataset.issue === issue.id;
  $("issue").dataset.issue = issue.id;
  $("issue").replaceChildren(
    make("div", {}, make("h2", {}, `${issue.repo} #${issue.number}`), make("h3", {}, issue.title)),
    make("div", {}, make("h2", {}, issue.status === "queued" ? `${difficulty(issue)}, ready to fix` : HEADINGS[issue.status] ?? "Status"), make("p", {}, why ?? "")),
    ...fixParts(issue),
    ...(issue.guide ? [make("div", {}, make("h2", {}, "Contribution guide"), make("p", {}, issue.guide))] : []),
    make("div", { className: "grow" }, make("h2", {}, "Report"), make("div", { className: "body", tabIndex: 0 }, issue.body || "No description")),
    make("div", { className: "actions" },
      ...startParts(issue),
      make("button", { className: "outline", onclick: () => openProject(issue.repo) }, "Open project"),
      make("button", { className: "outline", onclick: () => attempt(() => api.viewIssue(issue.id)) }, "View on GitHub"),
      make("button", { className: "outline", onclick: () => attempt(() => api.setSkipped(issue.id, !skipped)) }, skipped ? "Bring back" : "Skip")),
  );
  if (same) $("issue").querySelector(".body").scrollTop = place;
}

function chooseIssue(id) {
  issueId = id;
  drawRepos();
  drawIssue();
}

function draw(next) {
  const before = JSON.stringify(state.issues.find(issue => issue.id === issueId));
  state = next;
  tell(state.message, state.failed);
  $("start").textContent = state.running ? "Pause" : "Start";
  drawRepos();
  if (!issueId || JSON.stringify(state.issues.find(issue => issue.id === issueId)) !== before) drawIssue();
}

const dark = matchMedia("(prefers-color-scheme: dark)");
const colour = name => {
  const canvas = make("canvas", { width: 1, height: 1 }).getContext("2d");
  canvas.fillStyle = getComputedStyle($(name)).backgroundColor;
  canvas.fillRect(0, 0, 1, 1);
  return `#${[...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map(part => part.toString(16).padStart(2, "0")).join("")}`;
};
const mono = getComputedStyle(document.documentElement).getPropertyValue("--mono");
const terminalTheme = () => dark.matches
  ? { background: colour("terminal"), foreground: "#ececef", cursor: "#ececef", selectionBackground: "#ffffff33" }
  : { background: colour("terminal"), foreground: "#1b1b1f", cursor: "#1b1b1f", selectionBackground: "#00000022", yellow: "#8a6100", brightYellow: "#8a6100", white: "#66666f", brightWhite: "#1b1b1f", green: "#1d7544", brightGreen: "#1d7544" };

function applyTheme() {
  const page = colour("probe");
  monaco.editor.defineTheme("app", {
    base: dark.matches ? "vs-dark" : "vs", inherit: true, rules: [],
    colors: {
      "diffEditor.insertedLineBackground": dark.matches ? "#1f4a3180" : "#e9f7ee", "diffEditor.removedLineBackground": dark.matches ? "#5a252580" : "#fdeeee",
      "diffEditor.insertedTextBackground": "#00000000", "diffEditor.removedTextBackground": "#00000000",
      "editor.background": page, "editorGutter.background": page, "editor.lineHighlightBorder": "#00000000" },
  });
  monaco.editor.setTheme("app");
  for (const { terminal } of screens.values()) terminal.options.theme = terminalTheme();
}

self.MonacoEnvironment = { getWorker: () => new Worker("editor.worker.js", { type: "module" }) };
const look = {
  automaticLayout: true, fontFamily: mono, fontSize: 12.5, lineHeight: 22, minimap: { enabled: false }, scrollBeyondLastLine: false,
  overviewRulerLanes: 0, padding: { top: 14 }, renderLineHighlight: "none", links: false, unicodeHighlight: { invisibleCharacters: true, ambiguousCharacters: true },
};
document.body.append(make("div", { id: "probe", hidden: true, style: "background: var(--page)" }));
applyTheme();
dark.addEventListener("change", applyTheme);
const editor = monaco.editor.create($("code"), { ...look, ariaLabel: "Code editor" });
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

function openFix(id, repo, path) {
  $("changes").setAttribute("aria-pressed", "true");
  return openFile(repo, path, id);
}

async function openFile(repo, path, fix = "") {
  const key = `${keyOf(repo, path)}\n${fix && state.issues.find(issue => issue.id === fix)?.fix.commit}`;
  if (!files.has(key)) {
    const content = await attempt(() => fix ? api.readFix(fix, path) : api.readFile(repo, path));
    if (!content || files.has(key)) return;
    const uri = monaco.Uri.from({ scheme: "project", authority: repo.replace("/", "."), path: `/${path}`, query: fix });
    const original = monaco.editor.createModel(content.original, undefined, uri.with({ scheme: "original" }));
    const model = monaco.editor.createModel(content.text, undefined, uri);
    const item = { repo, path, fix, model, original, saved: model.getValue(), disk: content.text };
    model.onDidChangeContent(() => {
      clearTimeout(item.timer);
      item.timer = setTimeout(save, 600, key);
      $("changes").hidden = model.getValue() === original.getValue();
    });
    files.set(key, item);
  }
  await showFile(key);
}

async function reread(key) {
  const item = files.get(key);
  if (!item || item.fix || item.timer || item.conflict || edited(item)) return;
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
  item.model.dispose();
  item.original.dispose();
  drawTabs();
}

function drawTabs() {
  $("tabs").replaceChildren(...[...files].map(([key, item]) => make("div", { className: "tab" },
    make("button", {
      title: `${item.repo}/${item.path}`, onclick: () => showFile(key), tabIndex: key === file ? 0 : -1,
      attributes: { role: "tab", "aria-selected": String(key === file) },
    }, item.path.split("/").at(-1) + (item.fix ? " (fix)" : "")),
    make("button", { className: "close", onclick: () => closeFile(key), attributes: { "aria-label": `Close ${item.path}` } }, "×"))));
}

function drawEditor() {
  const item = files.get(file);
  const changed = Boolean(item) && item.model.getValue() !== item.original.getValue();
  const compare = changed && $("changes").getAttribute("aria-pressed") === "true";
  editor.updateOptions({ readOnly: Boolean(item?.fix) });
  diff.updateOptions({ readOnly: Boolean(item?.fix) });
  $("changes").hidden = !changed;
  $("find").hidden = !project;
  $("hint").hidden = Boolean(item);
  $("hint").textContent = project ? `${project} is open. Open a file to read or edit it.` : "Open a project to see its code here.";
  $("code").hidden = !item || compare;
  $("diff").hidden = !compare;
  diff.setModel(compare ? { original: item.original, modified: item.model } : null);
  editor.setModel(item?.model ?? null);
  if (item?.view) editor.restoreViewState(item.view);
}

async function openProject(repo) {
  $("hint").hidden = false;
  if (!file) $("hint").textContent = `Downloading ${repo}. Large projects can take a few minutes.`;
  const listed = await attempt(() => api.openProject(repo));
  if (listed) {
    project = repo;
    showTerminal(repo);
  }
  drawEditor();
  if (listed) openFinder(listed);
}

let listing = { all: [], changed: [] };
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
function openFinder(listed) {
  listing = listed;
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
    const terminal = new Terminal({ fontFamily: mono, fontSize: 12.5, lineHeight: 1.35, minimumContrastRatio: 4.5, theme: terminalTheme() });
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
api.on("state", async next => {
  draw(next);
  const names = new Set(state.repos.map(repo => repo.name));
  for (const key of [...screens.keys()]) if (key && !names.has(key)) forgetScreen(key);
  for (const [key, item] of [...files]) if (!names.has(item.repo)) closeFile(key);
  if (project && !names.has(project)) {
    project = null;
    drawEditor();
  }
});

$("start").addEventListener("click", () => attempt(() => state.running ? api.pause() : api.start()));
$("find").addEventListener("click", async () => {
  const listed = await attempt(() => api.files(project));
  if (listed) openFinder(listed);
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
$("add").addEventListener("submit", async event => {
  event.preventDefault();
  $("add-error").textContent = "";
  try {
    await api.addRepo($("repo").value);
    $("repo").value = "";
  } catch (error) {
    $("add-error").textContent = error.message;
  }
});
addEventListener("keydown", event => {
  if (!(event.metaKey || event.ctrlKey) || event.target.closest?.("#terminal")) return;
  if (event.key === "p" && project) { event.preventDefault(); $("find").click(); }
  if (event.key === "s") { event.preventDefault(); if (file) save(file); }
});
addEventListener("focus", () => { if (file) reread(file); });
addEventListener("blur", () => { for (const key of files.keys()) save(key); });
addEventListener("beforeunload", () => { for (const key of files.keys()) save(key); });

draw(await api.state());
drawEditor();
showTerminal("");

/** The editor and terminal both use Tab themselves, so F6 is the way out of them. */
addEventListener("keydown", event => {
  if (event.key !== "F6" || $("finder").open) return;
  event.preventDefault();
  event.stopPropagation();
  const areas = [...document.querySelectorAll("header, nav, #bar, #editor, #terminal, aside")];
  const step = event.shiftKey ? -1 : 1;
  const start = areas.findIndex(area => area.contains(document.activeElement));
  for (let moved = 1; moved <= areas.length; moved++) {
    const area = areas[(start + step * moved + areas.length * 2) % areas.length];
    const target = [...area.querySelectorAll("textarea, button:not([disabled]), input, .native-edit-context")]
      .find(item => item.tabIndex >= 0 && item.checkVisibility({ visibilityProperty: true }));
    if (target) return target.focus();
  }
}, true);
