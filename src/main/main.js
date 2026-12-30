import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { promisify } from "node:util";
import { app, BrowserWindow, dialog, ipcMain, Menu, net, powerMonitor, protocol, session, shell } from "electron";
import { Account } from "./account.js";
import * as claude from "./claude.js";
import { Copies } from "./copies.js";
import { collect, easiestFirst } from "./finder.js";
import { GitHub, isRepo, parseRepo } from "./github.js";
import { findProgram } from "./programs.js";
import { checkRepos } from "./run.js";
import { Sandbox } from "./sandbox.js";
import { recheck, solve } from "./solver.js";
import { stopped, Store } from "./store.js";
import { Terminals } from "./terminals.js";
import { Trail } from "./trail.js";
import { Workspace } from "./workspace.js";

const PAGE = "app://contributions/index.html";
const UI = join(app.getAppPath(), "dist");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".ttf": "font/ttf", ".woff2": "font/woff2" };
const POLICY = [
  "default-src 'none'", "script-src 'self'", "worker-src 'self'", "style-src 'self' 'unsafe-inline'",
  "font-src 'self'", "img-src 'self' data:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join("; ");

const run = promisify(execFile);
let window, account, store, workspace, copies, terminals, pause, checking, solving, job, leaving, trail, lockTimer;
let locked = true;
let lastUsed = 0;
let message = "";
let failed = false;

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true } }]);

async function servePage(request) {
  const path = normalize(join(UI, decodeURIComponent(new URL(request.url).pathname)));
  if (!path.startsWith(UI + sep) || !TYPES[extname(path)]) return new Response(null, { status: 404 });
  try {
    return new Response(await readFile(path), {
      headers: { "Content-Type": TYPES[extname(path)], "Content-Security-Policy": POLICY, "X-Content-Type-Options": "nosniff" },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}

// Apps opened from the dock do not get the PATH that a terminal has, so claude and git could be missed.
async function useTerminalPath() {
  if (process.platform === "win32") return;
  try {
    const { stdout } = await run(process.env.SHELL || "/bin/sh", ["-ilc", 'printf "\\n%s%s\\n" PATH= "$PATH"'], { timeout: 5000 });
    process.env.PATH = /^PATH=(.+)$/m.exec(stdout)?.[1] ?? process.env.PATH;
  } catch {}
}

async function githubToken() {
  if (process.env.GITHUB_TOKEN || process.env.GH_TOKEN) return process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  try {
    return (await run(findProgram("gh"), ["auth", "token"], { timeout: 10_000 })).stdout.trim() || undefined;
  } catch {}
}

const VISIBLE = ["id", "repo", "number", "title", "body", "status", "ease", "reason", "guide", "fix", "gone"];
const snapshot = () => ({
  repos: store.repos.map(name => ({ name, note: store.notes[name] ?? "" })),
  issues: easiestFirst(store.issues).map(issue => Object.fromEntries(VISIBLE.map(key => [key, issue[key]]))),
  running: Boolean(pause || solving), live: trail?.snapshot(), message, failed, settings: store.settings, name: account.name,
});
const send = (channel, ...values) => window?.isDestroyed() === false && window.webContents.send(channel, ...values);
const refresh = () => locked || send("state", snapshot());

function say(text, isError = false) {
  message = text;
  failed = isError;
  refresh();
}

async function start() {
  if (pause) return;
  if (!store.repos.length) return say("Add a repo first", true);
  const control = pause = new AbortController();
  say("Starting");
  try {
    const github = new GitHub({ token: await githubToken(), signal: control.signal, fetch: net.fetch });
    await checkRepos({
      store, log: say, signal: control.signal,
      collect: repo => collect(github, repo),
      rate: issues => claude.rate(issues, { signal: control.signal }),
    });
    pause = undefined;
    const ready = store.issues.filter(issue => issue.status === "queued").length;
    const missed = Object.keys(store.notes).length;
    say(`${ready} ${ready === 1 ? "issue is" : "issues are"} ready to fix${missed ? `, ${missed} ${missed === 1 ? "repo" : "repos"} could not be checked` : ""}`, missed > 0);
  } catch (error) {
    pause = undefined;
    if (control.signal.aborted) say("Paused");
    else say(error.message, true);
  }
}

async function work() {
  if (solving) return;
  const { signal } = solving = new AbortController();
  const watch = (event, folder) => trail?.claude(event, folder);
  const own = name => (request, options) => claude[name](request, { ...options, signal, watch });
  const helper = { plan: own("plan"), fix: own("fix"), review: own("review") };
  const sandbox = new Sandbox(undefined, text => trail?.print(text), text => trail?.step(trail.stage ?? 0, text));
  let issue;
  try {
    await sandbox.clean();
    while ((issue = store.issues.find(item => item.status === "waiting"))) {
      const name = `${issue.repo} #${issue.number}`;
      const { id } = issue;
      store.updateIssue(id, { status: "solving" });
      trail = new Trail(id, () => locked || !trail || send("live", trail.snapshot()));
      const log = (text, stage) => {
        trail.step(stage, text);
        say(`${name}: ${text}`);
      };
      const result = await (issue.keep ? recheck : solve)({ issue, copies, sandbox, claude: helper, plans: store.plans, signal, log, print: text => trail?.print(text) });
      store.updateIssue(id, { ...result, fix: { ...result.fix, trail: trail.end() } });
      trail = undefined;
      say(result.status === "fixed" ? `${name}: a fix is ready to read` : `${name}: no fix this time`);
    }
    solving = undefined;
    refresh();
  } catch (error) {
    trail?.end();
    solving = trail = undefined;
    for (const item of store.issues) if (item.status === "solving" || item.status === "waiting") store.updateIssue(item.id, { keep: undefined, ...stopped(item) });
    if (signal.aborted) say("Paused");
    else say(error.message, true);
  }
}

const findIssue = id => {
  const issue = store.issues.find(item => item.id === id);
  if (!issue) throw new Error("That issue is no longer in the list");
  return issue;
};
const known = repo => {
  if (!store.repos.includes(repo)) throw new Error("Add that repo first");
  return repo;
};

function unlock(key) {
  store ??= new Store(app.getPath("userData"), key);
  locked = false;
  lastUsed = Date.now();
  refresh();
}

function lock() {
  clearTimeout(lockTimer);
  lockTimer = undefined;
  if (locked) return;
  locked = true;
  send("locked");
}

/** The window saves open edits and then locks. If it does not answer, the app locks anyway. */
function askToLock() {
  if (locked || lockTimer) return;
  send("locking");
  lockTimer = setTimeout(lock, 3000);
}

async function toolStatus() {
  const has = name => { try { return Boolean(findProgram(name)); } catch { return false; } };
  const works = (name, ...values) => run(findProgram(name), values, { timeout: 10_000, windowsHide: true }).then(() => true, () => false);
  return { git: has("git") && await works("git", "--version"), claude: has("claude") && await works("claude", "--version"), docker: has("docker") && await works("docker", "info") };
}

/** Everything that works without signing in. All other actions are refused while the app is locked. */
const entrance = {
  account: () => ({ name: account.name, locked }),
  async register(name, password) {
    const { key, code } = await account.register(name, password);
    unlock(key);
    return code;
  },
  async signIn(password) {
    unlock(await account.signIn(password));
  },
  async recover(code, password) {
    unlock(await account.recover(code, password));
  },
  async startAgain() {
    if (!locked) throw new Error("Lock the app first");
    pause?.abort();
    solving?.abort();
    terminals.closeAll();
    await Promise.allSettled([checking, job]);
    store = undefined;
    const folder = app.getPath("userData");
    await rm(join(folder, "contributions.dat"), { force: true });
    await rm(join(folder, "copies"), { recursive: true, force: true });
    account.forget();
    window.reload();
  },
};

const actions = {
  state: snapshot,
  async addRepo(text) {
    const repo = parseRepo(String(text));
    if (!repo) throw new Error("Use a GitHub link or owner/name");
    const github = new GitHub({ token: await githubToken(), signal: AbortSignal.timeout(8000), fetch: net.fetch, wait: async () => { throw new Error("GitHub is busy"); } });
    // Without an answer the project is added as it was typed, so this also works offline.
    const found = await github.original(repo).catch(() => ({ name: repo, fork: false }));
    if (!found) throw new Error(`GitHub has no public project ${repo}`);
    store.addRepo(found.name);
    refresh();
    return found.fork ? { copy: repo, name: found.name } : null;
  },
  removeRepo(repo) {
    if (store.issues.some(issue => issue.repo === known(repo) && issue.status === "solving")) throw new Error("Pause the work first");
    terminals.close(repo);
    store.removeRepo(repo);
    refresh();
  },
  start() {
    checking ??= start().finally(() => { checking = undefined; });
  },
  pause() {
    pause?.abort();
    solving?.abort();
  },
  fixIssue(id) {
    const issue = findIssue(id);
    if (!["queued", "stuck"].includes(issue.status)) throw new Error("This issue is not ready to fix");
    if (store.issues.some(item => item.repo === issue.repo && item.id !== id && ["solving", "waiting", "fixed"].includes(item.status))) {
      throw new Error("Finish the other fix for this project first. The app keeps to one at a time per project.");
    }
    store.updateIssue(id, { status: "waiting", fix: undefined, retry: issue.status === "stuck" });
    refresh();
    job ??= work().finally(() => { job = undefined; });
  },
  fixParts(id) {
    const { repo, fix } = findIssue(id);
    if (!fix?.commit) throw new Error("There is no fix for this issue");
    return copies.parts(repo, fix);
  },
  async keepParts(id, keep) {
    const { repo, fix, status } = findIssue(id);
    if (status !== "fixed" || !fix?.commit) throw new Error("There is no fix for this issue");
    const all = await copies.parts(repo, fix);
    const chosen = all.filter(part => Array.isArray(keep) && keep.includes(part.id)).map(part => part.id);
    if (findIssue(id).status !== "fixed") throw new Error("This fix is already being checked");
    if (!chosen.length) throw new Error("Nothing would be left. Discard the fix instead");
    if (chosen.length === all.length) store.updateIssue(id, { fix: { ...fix, approved: true, note: undefined } });
    else {
      store.updateIssue(id, { status: "waiting", keep: chosen });
      job ??= work().finally(() => { job = undefined; });
    }
    refresh();
  },
  discardFix(id) {
    if (findIssue(id).status !== "fixed") throw new Error("There is no fix for this issue");
    store.updateIssue(id, { status: "queued", fix: undefined });
    refresh();
  },
  setSkipped(id, skipped) {
    const issue = findIssue(id);
    if (["solving", "waiting"].includes(issue.status)) throw new Error("Pause the work first");
    if (skipped) store.updateIssue(id, { status: "skipped", before: issue.status });
    else store.updateIssue(id, { status: issue.before ?? "unrated" });
    refresh();
  },
  async viewIssue(id) {
    const { repo, number } = findIssue(id);
    if (isRepo(repo) && Number.isInteger(number)) await shell.openExternal(`https://github.com/${repo}/issues/${number}`);
  },
  async openProject(repo) {
    await workspace.open(known(repo));
    return workspace.files(repo);
  },
  files: repo => workspace.files(known(repo)),
  search: (repo, words, exactCase) => workspace.search(known(repo), words, exactCase === true),
  readFile: (repo, path) => workspace.read(known(repo), String(path)),
  saveFile: (repo, path, text, previous) => workspace.save(known(repo), String(path), text, previous),
  createEntry: (repo, path, asFolder) => workspace.create(known(repo), path, asFolder === true),
  renameEntry: (repo, from, to) => workspace.rename(known(repo), from, to),
  trashEntry: async (repo, path) => shell.trashItem(await workspace.entry(known(repo), path)),
  showEntry: async (repo, path) => shell.showItemInFolder(await workspace.entry(known(repo), path)),
  openTerminal: (repo, columns, rows) => terminals.open(repo ? known(repo) : "", repo ? workspace.folder(repo) : homedir(), columns, rows),
  typeInTerminal: (key, text) => terminals.type(key, text),
  resizeTerminal: (key, columns, rows) => terminals.resize(key, columns, rows),
  lock,
  setSetting(name, value) {
    store.set(name, value);
    refresh();
  },
  changePassword: (current, next) => account.changePassword(current, next),
  newCode: password => account.newCode(password),
  toolStatus,
};

const working = new Set();
ipcMain.handle("action", async (event, name, ...values) => {
  if (event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== PAGE) return { error: "Not allowed" };
  const open = Object.hasOwn(entrance, name);
  if (!open && !Object.hasOwn(actions, name)) return { error: "Not allowed" };
  if (!open && locked) return { error: "The app is locked" };
  const work = Promise.resolve().then(() => (open ? entrance : actions)[name](...values));
  working.add(work);
  try {
    return { value: await work };
  } catch (error) {
    return { error: error.message };
  } finally {
    working.delete(work);
  }
});

function openWindow() {
  window = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 560, title: "Contributions", autoHideMenuBar: true, icon: join(app.getAppPath(), "assets/icon.png"),
    webPreferences: { preload: join(app.getAppPath(), "src/main/preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: false },
  });
  window.webContents.on("input-event", () => { lastUsed = Date.now(); });
  window.loadURL(PAGE);
}

app.on("web-contents-created", (_, contents) => {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", event => event.preventDefault());
  contents.on("will-attach-webview", event => event.preventDefault());
  // Electron has no right-click menu of its own.
  contents.on("context-menu", (_, { isEditable, selectionText, editFlags }) => {
    const items = [
      isEditable && editFlags.canCut && { role: "cut" },
      (editFlags.canCopy || selectionText) && { role: "copy" },
      (isEditable || editFlags.canPaste) && { role: "paste" },
    ].filter(Boolean);
    if (items.length) Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(contents) });
  });
});

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { window?.restore(); window?.focus(); });
  app.on("window-all-closed", () => app.quit());
  // Quitting waits, so that no edit is lost and no container keeps running.
  app.on("before-quit", async event => {
    if (leaving === "ready") return;
    event.preventDefault();
    if (leaving) return;
    leaving = "waiting";
    pause?.abort();
    solving?.abort();
    if (window && !window.isDestroyed()) {
      const closed = new Promise(resolve => window.once("closed", resolve));
      window.close();
      await closed;
    }
    terminals?.closeAll();
    await Promise.allSettled([...working, job]);
    leaving = "ready";
    app.quit();
  });
  // Electron only becomes ready after this file has finished loading, so this cannot be awaited.
  app.whenReady().then(ready);
}

async function ready() {
  protocol.handle("app", servePage);
  session.defaultSession.setPermissionRequestHandler((_, permission, done) => done(permission === "clipboard-sanitized-write"));
  session.defaultSession.setPermissionCheckHandler((_, permission) => permission === "clipboard-sanitized-write");
  await useTerminalPath();
  try {
    account = new Account(app.getPath("userData"));
  } catch (error) {
    dialog.showErrorBox("Contributions cannot open", `${error.message}\n\nRestore this file from a backup. To start again, move it away.`);
    leaving = "ready";
    return app.quit();
  }
  workspace = new Workspace(join(homedir(), "Contributions"));
  copies = new Copies(join(app.getPath("userData"), "copies"));
  terminals = new Terminals((key, text) => send("terminal", key, text), key => send("terminalClosed", key));
  // The default menu can reload the page and open developer tools. A Mac needs its menu for copy and paste.
  Menu.setApplicationMenu(process.platform === "darwin" ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]) : null);
  for (const event of ["suspend", "lock-screen"]) powerMonitor.on(event, () => { if (store?.settings.lockOnSleep) askToLock(); });
  setInterval(() => { if (!locked && Date.now() - lastUsed > store.settings.lockAfter * 60_000) askToLock(); }, 10_000);
  openWindow();
}
