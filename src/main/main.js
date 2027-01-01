import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { app, BrowserWindow, dialog, ipcMain, Menu, net, powerMonitor, protocol, session, shell } from "electron";
import { Account } from "./account.js";
import { about, Chats, named } from "./chat.js";
import * as claude from "./claude.js";
import { Copies } from "./copies.js";
import { chanceOf, suggested } from "./chances.js";
import { claimOf, duplicate, pullsOf } from "./claims.js";
import { collect, easiestFirst } from "./finder.js";
import { GitHub, isRepo, parseRepo } from "./github.js";
import { checkKey, models } from "./openrouter.js";
import { findProgram } from "./programs.js";
import { checkText, listPulls, sendPull } from "./pulls.js";
import { checkRepos } from "./run.js";
import { Sandbox } from "./sandbox.js";
import { branchOf, recheck, solve } from "./solver.js";
import { finished, stopped, Store } from "./store.js";
import { Terminals } from "./terminals.js";
import { readEvent, Spending, Trail } from "./trail.js";
import { monthStart, summary } from "./usage.js";
import { Workspace } from "./workspace.js";

const PAGE = "app://contributions/index.html";
const UI = join(app.getAppPath(), "dist");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".ttf": "font/ttf", ".woff2": "font/woff2" };
const POLICY = [
  "default-src 'none'", "script-src 'self'", "worker-src 'self'", "style-src 'self' 'unsafe-inline'",
  "font-src 'self'", "img-src 'self' data:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join("; ");

const run = promisify(execFile);
// Many models on OpenRouter remember much less than Claude, so they get a shorter overview of a project.
const SMALL_ROOM = 80_000;
const WAIT = 10_000;
let window, account, store, chats, workspace, copies, terminals, pause, checking, starting, leaving, lockTimer, sending;
/** The fixes being written now, by issue. */
const fixes = new Map();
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

/** Git often knows the person already, from the first time they pushed something. It must never ask here. */
const savedSignIn = () => new Promise(done => {
  const child = execFile(findProgram("git"), ["credential", "fill"], {
    timeout: 10_000, windowsHide: true, cwd: homedir(), env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_ASKPASS: "", SSH_ASKPASS: "" },
  }, (_, stdout) => done(/^password=(.+)$/m.exec(stdout ?? "")?.[1]));
  child.stdin.on("error", () => {});
  child.stdin.end("protocol=https\nhost=github.com\n\n");
}).catch(() => undefined);
const signedIn = async () => {
  const token = await githubToken() ?? await savedSignIn();
  return token && new GitHub({ token, signal: AbortSignal.timeout(120_000), fetch: net.fetch });
};

const ASKED_FOR = 10 * 60_000;
/** Asks GitHub who else has a pull request for this issue, unless that was asked a moment ago. */
async function lookForPulls(id, again, known) {
  const { repo, number, asked } = findIssue(id);
  if (!again && asked > Date.now() - ASKED_FOR) return;
  const token = known ?? await githubToken();
  const github = new GitHub({ token, signal: AbortSignal.timeout(60_000), fetch: net.fetch, wait: async () => {
    throw new Error(`GitHub answers no more questions right now. Try again later${token ? "" : ", or sign in to GitHub, which allows many more"}.`);
  } });
  const [{ closed, pulls, replied }, me] = await Promise.all([pullsOf(github, repo, number), token ? github.me() : undefined]);
  store.updateIssue(id, { asked: Date.now(), gone: closed, replied, pulls: pulls.map(pull => ({ ...pull, mine: pull.by === me?.login })) });
  refresh();
}
const SURE = 5, MAX_LOOKS = 8;
/** Asks GitHub about the issues that are suggested first, so that none of them has turned out to be done already. */
async function confirmSuggested(signal, token) {
  for (let looks = 0; looks < MAX_LOOKS; looks++) {
    const next = suggested(store.issues, store.counts).slice(0, SURE).find(({ asked }) => !(asked > Date.now() - ASKED_FOR));
    if (!next || signal.aborted) return;
    await lookForPulls(next.id, false, token);
  }
}
function refuseDuplicate(id) {
  const claim = claimOf(findIssue(id));
  if (claim.taken) throw new Error(duplicate(claim));
}

/** What Claude Code needs to use OpenRouter, or nothing when it uses the person's own login. */
function router() {
  const { use, key, model } = store.ai;
  if (use !== "openrouter") return;
  const folder = join(app.getPath("userData"), "openrouter");
  mkdirSync(folder, { recursive: true });
  return { key, model: model.id, prices: model, folder };
}

const MAX_HINT = 2000;
const VISIBLE = ["id", "repo", "number", "title", "body", "status", "ease", "reason", "guide", "fix", "gone", "hint", "halt"];
const snapshot = () => ({
  repos: store.repos.map(name => ({ name, note: store.notes[name] ?? "", counts: store.counts[name] })),
  issues: easiestFirst(store.issues).map(issue => ({ ...Object.fromEntries(VISIBLE.map(key => [key, issue[key]])), begun: Boolean(issue.progress), again: Boolean(issue.earlier), pulls: issue.pulls ?? [], asked: issue.asked, claim: claimOf(issue), chance: chanceOf(issue, store.counts[issue.repo]?.outside) })),
  checking: Boolean(pause), lives: [...fixes.values()].flatMap(({ trail }) => trail ? [trail.snapshot()] : []), message, failed, settings: store.settings, name: account.name,
  ai: { use: store.ai.use, model: store.ai.model, hasKey: Boolean(store.ai.key) },
});
const send = (channel, ...values) => window?.isDestroyed() === false && window.webContents.send(channel, ...values);
const refresh = () => locked || send("state", snapshot());

function say(text, isError = false) {
  message = text;
  failed = isError;
  refresh();
}

/** The projects that wait to be checked, with what to say before their check. */
const due = new Map();
function check(repos, before = "") {
  for (const repo of repos) due.set(repo, before);
  checking ??= (async () => {
    while (due.size) {
      const now = new Map(due);
      due.clear();
      await start(now);
    }
    checking = undefined;
  })();
}

async function start(repos) {
  const control = pause = new AbortController();
  say([...repos.values()][0] || "Starting");
  const through = router();
  const spending = new Spending(through?.prices), began = Date.now();
  try {
    const github = new GitHub({
      token: await githubToken(), signal: control.signal, fetch: net.fetch,
      wait: async ms => {
        const seconds = Math.ceil(ms / 1000);
        say(`GitHub allows only a few questions a minute. Going on in ${seconds} ${seconds === 1 ? "second" : "seconds"}`);
        await wait(ms, undefined, { signal: control.signal });
        say("Reading more from GitHub");
      },
    });
    await checkRepos({
      store, repos: [...repos.keys()].filter(repo => store.repos.includes(repo)),
      log: text => say(`${[...repos.values()].filter(Boolean).join(" ")} ${text}`.trim()), signal: control.signal,
      collect: repo => collect(github, repo),
      rate: (issues, rules) => claude.rate(issues, { rules, signal: control.signal, router: through, watch: event => spending.add(event) }),
    });
    say("Looking again at the issues with the best chance");
    // Without a GitHub sign-in this can run into its limit. The issue pages ask again.
    await confirmSuggested(control.signal, github.token).catch(() => {});
    control.signal.throwIfAborted();
    pause = undefined;
    const ready = store.issues.filter(issue => issue.status === "queued" && !claimOf(issue).taken).length;
    const missed = Object.keys(store.notes).length;
    say(`${ready} ${ready === 1 ? "issue is" : "issues are"} ready to fix${missed ? `, ${missed} ${missed === 1 ? "repo" : "repos"} could not be checked` : ""}`, missed > 0);
  } catch (error) {
    pause = undefined;
    if (control.signal.aborted) say("Paused");
    else say(error.message, true);
  } finally {
    store.addUsage({ kind: "rate", ...spending.total, time: Date.now() - began, billed: Boolean(through) });
  }
}

/** After a restart, Docker Desktop and the internet can take a while to be there. */
async function untilReady(signal) {
  while (!signal.aborted) {
    const docker = await run(findProgram("docker"), ["info"], { timeout: 20_000, windowsHide: true }).then(() => true, () => false);
    if (docker && net.isOnline()) return;
    say(docker ? "There is no internet yet. The stopped fix continues by itself once there is." : "Start Docker Desktop, and the stopped fix continues by itself.");
    await wait(WAIT, undefined, { signal }).catch(() => {});
  }
  signal.throwIfAborted();
}

const checkHint = hint => {
  if (typeof hint !== "string" || hint.length > MAX_HINT) throw new Error(`Keep the hint under ${MAX_HINT} characters`);
  return hint.trim() || undefined;
};
const release = (item, more) => store.updateIssue(item.id, { keep: undefined, earlier: undefined, progress: undefined, ...stopped(item), ...more });
const waiting = () => store.issues.filter(item => item.status === "waiting" && !fixes.has(item.id));

/** Every fix would meet the same problem, so those that wait do not start either. */
function halt(error) {
  for (const item of waiting()) release(item);
  say(error.message, true);
}

/** Starts the fixes that wait: one for each project, and no more at once than the setting allows. */
function work(again) {
  if (starting || leaving || !waiting().length) return;
  if (fixes.size) return launch();
  const control = new AbortController(), { signal } = control;
  const prepare = async () => {
    const sandbox = shelf();
    if (again) await untilReady(signal);
    // These clear everything the app has in Docker and in its copies, so no fix may be running.
    await copies.tidy();
    await sandbox.clean();
    await sandbox.makeRoom().catch(() => {});
    signal.throwIfAborted();
  };
  starting = { control, done: prepare().then(() => {
    starting = undefined;
    launch();
  }, error => {
    starting = undefined;
    if (!signal.aborted) halt(error);
    else if (!leaving) work();
  }) };
}

function launch() {
  for (const issue of waiting()) {
    if (leaving || fixes.size >= store.settings.atOnce) return;
    if ([...fixes.values()].some(({ repo }) => repo === issue.repo)) continue;
    const fix = { repo: issue.repo, control: new AbortController() };
    fixes.set(issue.id, fix);
    fix.done = write(issue, fix).finally(() => {
      fixes.delete(issue.id);
      refresh();
      work();
    });
  }
}

async function write(issue, fix) {
  const { signal } = fix.control, { id } = issue;
  const name = `${issue.repo} #${issue.number}`, through = router();
  let steps = 0, limit = 0;
  const trail = fix.trail = new Trail(id, () => locked || !fixes.has(id) || send("live", trail.snapshot()), Date.now, through?.prices);
  const own = name => (request, options) => {
    limit += request.requests ?? 0;
    return claude[name](request, { ...options, signal, router: through, watch: (event, folder) => {
      if (name === "fix" && event.type === "result") steps += event.num_turns || 0;
      trail.claude(event, folder);
    } });
  };
  const { repo, number, title, keep } = issue;
  const log = ({ tokens, cost, time }, result) =>
    store.addUsage({ id, kind: keep ? "check" : "fix", repo, number, title, tokens, cost, time, steps, limit, billed: Boolean(through), result });
  const helper = { plan: own("plan"), fix: own("fix"), review: own("review") };
  const print = text => trail.print(text);
  const sandbox = new Sandbox(undefined, print, text => trail.step(trail.stage ?? 0, text), store);
  const tellStep = (text, stage) => {
    trail.step(stage, text);
    say(`${name}: ${text}`);
  };
  const goBack = () => issue.earlier && copies.goTo(repo, branchOf(issue), issue.earlier.commit).catch(() => {});
  try {
    store.updateIssue(id, { status: "solving" });
    const result = await (keep ? recheck : solve)({ issue, copies, sandbox, claude: helper, plans: store.plans, signal, log: tellStep, print, remember: progress => store.updateIssue(id, { progress }), ...(through && { room: SMALL_ROOM }) });
    const kept = trail.end();
    fix.trail = undefined;
    log(kept, result.status);
    if (result.status !== "fixed") await goBack();
    store.updateIssue(id, finished(issue, { ...result, fix: { ...result.fix, trail: kept, by: through?.model } }));
    say(result.status === "fixed" ? `${name}: a fix is ready to read` : `${name}: no fix this time`);
  } catch (error) {
    log(trail.end(), "stopped");
    fix.trail = undefined;
    // Closing the app is not a pause: the work continues when the app is opened again.
    if (leaving) return;
    await goBack();
    release(issue, signal.aborted ? {} : { halt: error.message });
    if (signal.aborted) say(`${name}: paused`);
    else halt(error);
  }
}

/** Stops one fix, or all of them. */
function pauseFixes(id) {
  for (const item of waiting()) if (!id || item.id === id) release(item);
  for (const [key, { control }] of fixes) if (!id || key === id) control.abort();
  if (!waiting().length) starting?.control.abort();
  refresh();
}

const allStopped = () => Promise.allSettled([checking, starting?.done, ...[...fixes.values()].map(({ done }) => done)]);

/** While a fix is being written, Claude reads the copy it is written in, and otherwise the person's own folder. */
async function folderFor(repo) {
  const writing = [...fixes.values()].some(fix => fix.repo === repo && fix.trail) && copies.folder(repo);
  return writing && existsSync(writing) ? writing : workspace.open(repo);
}
const MAX_VIEW = 4000;
function viewed({ path, selection } = {}) {
  return typeof path === "string" && path ? { path: path.slice(0, 500), selected: typeof selection === "string" && selection ? selection.slice(0, MAX_VIEW) : undefined } : undefined;
}
const READS = { read: "Reading", search: "Searching for" };
const openChats = () => new Chats({
  store, folder: folderFor,
  show: repo => locked || send("chat", chats.state(repo)),
  facts: (repo, view, question) => {
    const live = [...fixes.values()].find(fix => fix.repo === repo)?.trail?.snapshot();
    const issues = easiestFirst(store.issues);
    return { ...about({ repo, issues, live, view: viewed(view), outside: store.counts[repo]?.outside }), named_issues: named(question, repo, issues) };
  },
  ask: async (request, { repo, signal, tell }) => {
    const through = router(), spending = new Spending(through?.prices), began = Date.now();
    try {
      return await claude.chat(request, { signal, router: through, watch: (event, folder) => {
        spending.add(event);
        const step = readEvent(event, folder).findLast(({ kind }) => READS[kind]);
        if (step) tell(`${READS[step.kind]} ${step.text}`);
      } });
    } finally {
      store.addUsage({ kind: "chat", repo, ...spending.total, time: Date.now() - began, billed: Boolean(through) });
    }
  },
});

const shelf = () => new Sandbox(undefined, undefined, undefined, store);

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
  const opened = !store;
  store ??= new Store(app.getPath("userData"), key);
  locked = false;
  lastUsed = Date.now();
  if (opened) {
    chats = openChats();
    work(true);
    const unchecked = store.repos.filter(repo => !store.counts[repo]);
    if (unchecked.length) check(unchecked);
  }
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
  const github = await signedIn().then(found => found ? found.me().then(({ login }) => login, () => "") : "");
  return { github, git: has("git") && await works("git", "--version"), claude: has("claude") && await works("claude", "--version"), docker: has("docker") && await works("docker", "info") };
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
    if (store) pauseFixes();
    terminals.closeAll();
    await Promise.all([allStopped(), chats?.end()]);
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
    check([known(found.name)], found.fork ? `${repo} is a copy of ${found.name}, so ${found.name} was added. That is where the issues are.` : `${found.name} was added.`);
    refresh();
  },
  removeRepo(repo) {
    if (store.issues.some(issue => issue.repo === known(repo) && issue.status === "solving")) throw new Error("Pause the work first");
    terminals.close(repo);
    chats.end(repo);
    store.removeRepo(repo);
    refresh();
  },
  start() {
    if (!store.repos.length) return say("Add a repo first", true);
    check(store.repos);
  },
  pause() {
    due.clear();
    pause?.abort();
  },
  pauseFix(id) {
    findIssue(id);
    pauseFixes(id);
  },
  checkPulls: (id, again) => lookForPulls(id, again === true),
  async fixIssue(id, hint = "", fresh = false, anyway = false) {
    if (anyway !== true) {
      // Without an answer from GitHub the fix may start, because the question comes again before anything is sent.
      await lookForPulls(id).catch(() => {});
      refuseDuplicate(id);
    }
    const issue = findIssue(id);
    if (!["queued", "stuck"].includes(issue.status)) throw new Error("This issue is not ready to fix");
    const told = checkHint(hint);
    if (store.issues.some(item => item.repo === issue.repo && item.id !== id && !item.fix?.pull && ["solving", "waiting", "fixed"].includes(item.status))) {
      throw new Error("Finish the other fix for this project first. The app keeps to one at a time per project.");
    }
    store.updateIssue(id, { status: "waiting", fix: undefined, halt: undefined, retry: issue.status === "stuck", ...(fresh && { progress: undefined }), hint: told });
    refresh();
    work();
  },
  redoFix(id, hint = "") {
    const { status, fix } = findIssue(id);
    if (status !== "fixed" || !fix?.commit) throw new Error("There is no fix for this issue");
    if (fix.pull) throw new Error("This fix is already in a pull request");
    store.updateIssue(id, { status: "waiting", earlier: fix, fix: undefined, halt: undefined, progress: undefined, retry: false, hint: checkHint(hint) });
    refresh();
    work();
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
    if (!chosen.length) throw new Error("Nothing would be left. Delete the fix instead");
    if (chosen.length === all.length) store.updateIssue(id, { fix: { ...fix, approved: true, note: undefined } });
    else {
      store.updateIssue(id, { status: "waiting", keep: chosen });
      work();
    }
    refresh();
  },
  async deleteFix(id) {
    const check = () => {
      const issue = findIssue(id);
      if (issue.status !== "fixed") throw new Error("There is no fix for this issue");
      if (issue.fix.pull) throw new Error("This fix is already in a pull request");
      if (sending) throw new Error("Wait until the pull request is sent");
      return issue;
    };
    const issue = check(), { repo, number, fix } = issue;
    // The private copy may be gone already. That must not keep the project blocked.
    await copies.forget(repo, branchOf(issue), fix.base).catch(() => {});
    check();
    store.updateIssue(id, { status: "queued", fix: undefined, hint: undefined, progress: undefined });
    say(`The fix for ${repo} #${number} was deleted. You can start on another issue.`);
  },
  setSkipped(id, skipped) {
    const issue = findIssue(id);
    if (["solving", "waiting"].includes(issue.status)) throw new Error("Pause the work first");
    if (skipped) store.updateIssue(id, { status: "skipped", before: issue.status });
    else store.updateIssue(id, { status: issue.before ?? "unrated" });
    refresh();
  },
  async pulls() {
    const github = await signedIn();
    return github ? listPulls(github) : null;
  },
  sendFix(id, title, text, anyway) {
    if (sending) throw new Error("A pull request is already being sent");
    sending = (async () => {
      const { repo, number, fix, status } = findIssue(id);
      if (status !== "fixed" || !fix?.approved) throw new Error("Approve the fix first");
      if (fix.pull) throw new Error("This fix has already been sent");
      const checked = checkText(title, text);
      const github = await signedIn();
      if (!github) throw new Error("Sign in to GitHub first. The Pull requests page says how.");
      if (anyway !== true) {
        await lookForPulls(id, true, github.token);
        refuseDuplicate(id);
      }
      const pull = await sendPull({ github, copies, repo, number, fix, ...checked, log: text => say(`${repo} #${number}: ${text}`) });
      store.updateIssue(id, { fix: { ...fix, ...checked, pull } });
      say(`Pull request #${pull.number} is open in ${repo}`);
      return pull.number;
    })().finally(() => { sending = undefined; });
    return sending;
  },
  async viewPull(repo, number) {
    if (isRepo(repo) && Number.isInteger(number)) await shell.openExternal(`https://github.com/${repo}/pull/${number}`);
  },
  chat: repo => chats.state(known(repo)),
  askClaude: (repo, question, view) => chats.send(known(repo), question, view ?? undefined),
  stopChat: repo => chats.stop(known(repo)),
  clearChat: repo => chats.clear(known(repo)),
  usage: all => summary(store.usage, all === true ? 0 : monthStart()),
  models: () => models(net.fetch),
  async setAi({ use, key, model } = {}) {
    const changes = {};
    if (key) changes.key = await checkKey(net.fetch, key);
    if (model) {
      changes.model = (await models(net.fetch)).find(({ id }) => id === model);
      if (!changes.model) throw new Error("OpenRouter does not offer that model for this kind of work");
    }
    if (use === "claude" || use === "openrouter") changes.use = use;
    if (use === "openrouter" && !(changes.key ?? store.ai.key)) throw new Error("Paste your OpenRouter key first");
    if (use === "openrouter" && !(changes.model ?? store.ai.model)) throw new Error("Choose a model first");
    store.setAi(changes);
    refresh();
  },
  forgetKey() {
    store.setAi({ key: "" });
    refresh();
  },
  async viewSite(name) {
    const sites = { key: "https://openrouter.ai/settings/keys", gh: "https://cli.github.com" };
    if (Object.hasOwn(sites, name)) await shell.openExternal(sites[name]);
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
  async setSetting(name, value) {
    store.set(name, value);
    refresh();
    if (name === "atOnce") work();
    // When Docker is not running, the next fix makes the room.
    if (name === "setupLimit") return (await shelf().makeRoom().catch(() => [])).length;
  },
  setups: () => shelf().setups(),
  deleteSetups: () => shelf().deleteSetups(),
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
    for (const item of store?.issues ?? []) if (item.status === "solving" || item.status === "waiting") store.updateIssue(item.id, { cuts: 0 });
    starting?.control.abort();
    for (const { control } of fixes.values()) control.abort();
    if (window && !window.isDestroyed()) {
      const closed = new Promise(resolve => window.once("closed", resolve));
      window.close();
      await closed;
    }
    terminals?.closeAll();
    await Promise.allSettled([...working, allStopped(), chats?.end()]);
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
