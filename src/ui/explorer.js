import { $, api, attempt, icon, make, redraw, tell } from "./dom.js";
import { openMenu } from "./menu.js";

const FOLDER_LIMIT = 500;
let repo = null, listing = { all: [], changed: [], added: [], empty: [] }, current = null, naming = null, actions = {};
const openFolders = new Set();

const nameOf = path => path.slice(path.lastIndexOf("/") + 1);
const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const joined = (parent, name) => parent ? `${parent}/${name}` : name;
const rows = () => [...$("tree").querySelectorAll("button")];
const rowOf = (path, folder) => $("tree").querySelector(`[data-key="${CSS.escape(folder ? `${path}/` : path)}"]`);

function reveal(path) {
  for (let parent = parentOf(path); parent; parent = parentOf(parent)) openFolders.add(parent);
}

function nameRow(style) {
  const { folder, from } = naming;
  const input = make("input", { value: from ? nameOf(from) : "", spellcheck: false, autocomplete: "off", maxLength: 200, style: `margin-left: ${style}px`,
    attributes: { "aria-label": from ? `New name for ${nameOf(from)}` : folder ? "Folder name" : "File name" } });
  let busy = false;
  const finish = async (keep, leaving = false) => {
    if (busy) return;
    const typed = input.value.trim().replace(/\\/g, "/");
    const path = joined(naming.parent, typed);
    if (!keep || !typed || path === from) return stopNaming();
    busy = true;
    try {
      if (from) await actions.rename(from, path, folder);
      else await api.createEntry(repo, path, folder);
    } catch (error) {
      busy = false;
      leaving ? stopNaming() : input.focus();
      return tell(error.message, true);
    }
    tell("");
    reveal(path);
    naming = null;
    await actions.refresh();
    if (from || folder) rowOf(path, folder)?.focus();
    else actions.open(path);
  };
  input.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Enter") finish(true);
    if (event.key === "Escape") {
      tell("");
      finish(false);
    }
  });
  // Going to another window should not throw away or save a half typed name.
  input.addEventListener("blur", () => { if (document.hasFocus() && naming) finish(true, true); });
  return input;
}

function stopNaming() {
  const { from, folder } = naming ?? {};
  naming = null;
  drawTree();
  if (from) rowOf(from, folder)?.focus();
}

function startNaming(next) {
  naming = next;
  if (next.parent) openFolders.add(next.parent);
  drawTree();
  const input = $("tree").querySelector("input");
  input.focus();
  input.scrollIntoView({ block: "nearest" });
  const end = next.folder ? -1 : input.value.lastIndexOf(".");
  input.setSelectionRange(0, end > 0 ? end : input.value.length);
}

/** Only open folders are drawn, so large projects stay quick. */
function drawTree() {
  const scroll = $("tree").scrollTop;
  const changed = new Set(listing.changed), added = new Set(listing.added), touched = new Set();
  for (const path of listing.changed) for (let parent = parentOf(path); parent && !touched.has(parent); parent = parentOf(parent)) touched.add(parent);
  const drawn = [];
  const add = (paths, parent, depth) => {
    const start = parent ? parent.length + 1 : 0, indent = 8 + depth * 14;
    const folders = new Map(), here = [];
    for (const path of paths) {
      const end = path.indexOf("/", start);
      if (end >= 0) {
        const name = path.slice(0, end);
        if (!folders.has(name)) folders.set(name, []);
        folders.get(name).push(path);
      } else if (path.length > start) here.push(path);
    }
    if (naming && !naming.from && naming.parent === parent) drawn.push(nameRow(indent));
    for (const [folder, inside] of [...folders].slice(0, FOLDER_LIMIT)) {
      const isOpen = openFolders.has(folder);
      if (naming?.from === folder && naming.folder) drawn.push(nameRow(indent));
      else drawn.push(make("button", { type: "button", key: `${folder}/`, className: touched.has(folder) ? "folder edited" : "folder", style: `padding-left: ${indent}px`, title: folder,
        attributes: { "aria-expanded": String(isOpen) }, onclick: () => toggle(folder) }, make("span", { className: "name" }, folder.slice(start))));
      if (isOpen) add(inside, folder, depth + 1);
    }
    for (const path of here.slice(0, FOLDER_LIMIT)) {
      if (naming?.from === path && !naming.folder) {
        drawn.push(nameRow(indent));
        continue;
      }
      const mark = added.has(path) ? ["U", "new", "Not in Git yet"] : changed.has(path) ? ["M", "edited", "Changed"] : null;
      const row = make("button", { type: "button", key: path, className: mark?.[1] ?? "", style: `padding-left: ${indent}px`, title: path, onclick: () => actions.open(path) },
        icon("file"), make("span", { className: "name" }, path.slice(start)), mark && make("span", { className: "mark", title: mark[2], attributes: { role: "img", "aria-label": mark[2] } }, mark[0]));
      if (current === path) row.setAttribute("aria-current", "true");
      drawn.push(row);
    }
    const left = Math.max(0, folders.size - FOLDER_LIMIT) + Math.max(0, here.length - FOLDER_LIMIT);
    if (left) drawn.push(make("p", { className: "quiet" }, `${left} more. Press Ctrl + P to find a file.`));
  };
  add([...new Set([...listing.all, ...listing.empty])].sort(), "", 0);
  redraw($("tree"), ...drawn);
  $("tree").scrollTop = scroll;
}

function toggle(folder) {
  openFolders.has(folder) ? openFolders.delete(folder) : openFolders.add(folder);
  drawTree();
}

async function remove(path, folder) {
  if (!confirm(`Move ${nameOf(path)}${folder ? " and everything in it" : ""} to the ${navigator.platform.startsWith("Win") ? "Recycle Bin" : "Trash"}?`)) return;
  await attempt(() => actions.remove(path, folder));
}

const entryOf = row => {
  const folder = row.dataset.key.endsWith("/");
  return { folder, path: folder ? row.dataset.key.slice(0, -1) : row.dataset.key };
};
const renameRow = ({ path, folder }) => startNaming({ from: path, folder, parent: parentOf(path) });

function showMenu(row, x, y) {
  const entry = row && entryOf(row);
  const parent = !entry ? "" : entry.folder ? entry.path : parentOf(entry.path);
  openMenu([
    { text: "New file", run: () => startNaming({ parent, folder: false }) },
    { text: "New folder", run: () => startNaming({ parent, folder: true }) },
    ...(entry ? [
      null,
      { text: "Copy path", run: () => attempt(() => navigator.clipboard.writeText(entry.path)) },
      { text: navigator.platform.startsWith("Win") ? "Show in File Explorer" : "Show in folder", run: () => attempt(() => api.showEntry(repo, entry.path)) },
      null,
      { text: "Rename", keys: "F2", run: () => renameRow(entry) },
      { text: "Delete", keys: "Delete", run: () => remove(entry.path, entry.folder) },
    ] : []),
  ], { x, y, label: entry ? nameOf(entry.path) : "Project" });
}

export function newEntry(folder) {
  const row = document.activeElement.closest?.("#tree button");
  const entry = row ? entryOf(row) : current ? { path: current } : null;
  startNaming({ folder, parent: !entry ? "" : entry.folder ? entry.path : parentOf(entry.path) });
}

export function showExplorer(next) {
  if (next.repo !== repo) {
    openFolders.clear();
    naming = null;
  }
  if (next.current !== current && next.current) reveal(next.current);
  ({ repo, listing, current } = next);
  for (const id of ["new-file", "new-folder", "refresh", "collapse"]) $(id).disabled = !repo;
  // A half typed name stays while files change in the background.
  if (!naming || !$("tree").querySelector("input")) drawTree();
}

export function setUpExplorer(given) {
  actions = given;
  // Pressing a button would first take the focus, and with it the chosen folder.
  for (const id of ["new-file", "new-folder"]) $(id).addEventListener("mousedown", event => event.preventDefault());
  $("new-file").addEventListener("click", () => newEntry(false));
  $("new-folder").addEventListener("click", () => newEntry(true));
  $("refresh").addEventListener("click", () => actions.refresh());
  $("collapse").addEventListener("click", () => { openFolders.clear(); drawTree(); });
  $("tree").addEventListener("contextmenu", event => {
    if (!repo || event.target.closest("input")) return;
    event.preventDefault();
    const row = event.target.closest("button");
    const box = row?.getBoundingClientRect();
    row?.focus();
    // The menu key gives no place, so the menu opens at the row.
    if (event.button === 2) showMenu(row, event.clientX, event.clientY);
    else showMenu(row, (box?.left ?? 0) + 40, box?.bottom ?? 100);
  });
  $("tree").addEventListener("keydown", event => {
    const row = event.target.closest("button");
    if (!row || event.ctrlKey || event.metaKey || event.altKey) return;
    const all = rows(), at = all.indexOf(row), entry = entryOf(row), isOpen = openFolders.has(entry.path);
    const work = {
      ArrowDown: () => all[at + 1]?.focus(),
      ArrowUp: () => all[at - 1]?.focus(),
      Home: () => all[0].focus(),
      End: () => all.at(-1).focus(),
      ArrowRight: () => entry.folder && (isOpen ? all[at + 1]?.focus() : toggle(entry.path)),
      ArrowLeft: () => entry.folder && isOpen ? toggle(entry.path) : rowOf(parentOf(entry.path), true)?.focus(),
      F2: () => renameRow(entry),
      Delete: () => remove(entry.path, entry.folder),
    }[event.key];
    if (!work) return;
    event.preventDefault();
    work();
  });
}
