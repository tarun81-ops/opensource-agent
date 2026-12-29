import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { promisify } from "node:util";
import { app, BrowserWindow, ipcMain, net, protocol, session, shell } from "electron";
import * as claude from "./claude.js";
import { Copies } from "./copies.js";
import { collect, easiestFirst } from "./finder.js";
import { GitHub, isRepo, parseRepo } from "./github.js";
import { findProgram } from "./programs.js";
import { checkRepos } from "./run.js";
import { Sandbox } from "./sandbox.js";
import { solve } from "./solver.js";
import { Store } from "./store.js";
import { Terminals } from "./terminals.js";
import { Workspace } from "./workspace.js";

const PAGE = "app://contributions/index.html";
const UI = join(app.getAppPath(), "dist");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".ttf": "font/ttf" };
const POLICY = [
  "default-src 'none'", "script-src 'self'", "worker-src 'self'", "style-src 'self' 'unsafe-inline'",
  "font-src 'self'", "img-src 'self' data:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join("; ");

const run = promisify(execFile);
let window, store, workspace, copies, terminals, pause, solving, job, leaving;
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
  running: Boolean(pause || solving), message, failed,
});
const send = (channel, ...values) => window?.isDestroyed() === false && window.webContents.send(channel, ...values);
const refresh = () => send("state", snapshot());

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
  const own = name => (request, options) => claude[name](request, { ...options, signal });
  const helper = { plan: own("plan"), fix: own("fix"), review: own("review") };
  const sandbox = new Sandbox();
  let issue;
  try {
    await sandbox.clean();
    while ((issue = store.issues.find(item => item.status === "waiting"))) {
      const name = `${issue.repo} #${issue.number}`;
      const { id } = issue;
      store.updateIssue(id, { status: "solving" });
      const result = await solve({ issue, copies, sandbox, claude: helper, plans: store.plans, signal, log: text => say(`${name}: ${text}`) });
      store.updateIssue(id, result);
      say(result.status === "fixed" ? `${name}: a fix is ready to read` : `${name}: no fix this time`);
    }
    solving = undefined;
    refresh();
  } catch (error) {
    solving = undefined;
    for (const item of store.issues) if (item.status === "solving" || item.status === "waiting") store.updateIssue(item.id, { status: "queued" });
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

const actions = {
  state: snapshot,
  addRepo(text) {
    const repo = parseRepo(String(text));
    if (!repo) throw new Error("Use a GitHub link or owner/name");
    store.addRepo(repo);
    refresh();
  },
  removeRepo(repo) {
    if (store.issues.some(issue => issue.repo === known(repo) && issue.status === "solving")) throw new Error("Pause the work first");
    terminals.close(repo);
    store.removeRepo(repo);
    refresh();
  },
  start: () => void start(),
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
    store.updateIssue(id, { status: "waiting", fix: undefined });
    refresh();
    job ??= work().finally(() => { job = undefined; });
  },
  readFix(id, path) {
    const { repo, fix } = findIssue(id);
    if (!fix?.commit || !fix.files.includes(path)) throw new Error("That file is not part of the fix");
    return copies.version(repo, fix, path);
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
  readFile: (repo, path) => workspace.read(known(repo), String(path)),
  saveFile: (repo, path, text, previous) => workspace.save(known(repo), String(path), text, previous),
  openTerminal: (repo, columns, rows) => terminals.open(repo ? known(repo) : "", repo ? workspace.folder(repo) : homedir(), columns, rows),
  typeInTerminal: (key, text) => terminals.type(key, text),
  resizeTerminal: (key, columns, rows) => terminals.resize(key, columns, rows),
};

const working = new Set();
ipcMain.handle("action", async (event, name, ...values) => {
  if (event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== PAGE || !Object.hasOwn(actions, name)) {
    return { error: "Not allowed" };
  }
  const work = Promise.resolve().then(() => actions[name](...values));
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
    width: 1440, height: 900, minWidth: 900, minHeight: 560, title: "Contributions", autoHideMenuBar: true,
    webPreferences: { preload: join(app.getAppPath(), "src/main/preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.loadURL(PAGE);
}

app.on("web-contents-created", (_, contents) => {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", event => event.preventDefault());
  contents.on("will-attach-webview", event => event.preventDefault());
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
  store = new Store(app.getPath("userData"));
  workspace = new Workspace(join(homedir(), "Contributions"));
  copies = new Copies(join(app.getPath("userData"), "copies"));
  terminals = new Terminals((key, text) => send("terminal", key, text), key => send("terminalClosed", key));
  openWindow();
}
