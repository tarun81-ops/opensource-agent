import { mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { joined } from "./claims.js";
import { open, replaceFile, seal } from "./crypto.js";
import { record } from "./usage.js";

const SETTINGS = { lockAfter: [10, 30, 60], lockOnSleep: [true, false], setupLimit: [5, 10, 20, 50], atOnce: [1, 2, 3, 4, 6] };
const unfinished = issue => issue.status === "solving" || issue.status === "waiting";
/** Stopped work can start again. A finished fix stays, even when checking only some of its parts or writing it again was stopped. */
export const stopped = ({ keep, earlier, ...issue }) => {
  if (!unfinished(issue)) return issue;
  if (!earlier) return { ...issue, status: issue.fix?.commit ? "fixed" : "queued" };
  const { progress, ...rest } = issue;
  return { ...rest, status: "fixed", fix: earlier };
};

/** The fix that holds up an issue: a project gets one at a time, until it is sent, set aside or deleted. */
export const inTheWay = (issues, { id, repo }) =>
  issues.find(item => item.repo === repo && item.id !== id && !item.fix?.pull && (unfinished(item) || item.status === "fixed"));

/** What finished work changes in its issue. When a fix was written again without success, the earlier one stays. */
export function finished({ earlier }, { status, fix, ...result }) {
  const failed = earlier && status !== "fixed";
  return {
    ...result, status: failed ? "fixed" : status, progress: undefined, cuts: undefined, earlier: undefined,
    fix: failed ? { ...earlier, note: `Writing it again gave no new fix, so this is still the earlier one. ${fix.problem}` } : fix,
  };
}

const MAX_CUTS = 3;
/**
 * Work that was cut off, because the app or the computer stopped, waits to be continued.
 * If that keeps happening, the work itself may be the cause, so then the person decides.
 */
const cutOff = issue => {
  if (!unfinished(issue)) return issue;
  const cuts = (issue.cuts ?? 0) + 1;
  return cuts > MAX_CUTS ? stopped({ ...issue, cuts: 0 }) : { ...issue, status: "waiting", cuts };
};

const read = path => {
  try {
    return readFileSync(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
};

export class Store {
  repos = [];
  issues = [];
  notes = {};
  /** How many issues each project has open, and where the ones that are not listed went. */
  counts = {};
  plans = {};
  usage = [];
  ai = { use: "claude", key: "", model: null };
  setups = {};
  chats = {};
  settings = { lockAfter: 10, lockOnSleep: true, setupLimit: 10, atOnce: 3 };

  constructor(folder, key) {
    mkdirSync(folder, { recursive: true });
    this.key = key;
    this.path = join(folder, "contributions.dat");
    const readable = join(folder, "contributions.json");
    const sealed = read(this.path);
    const old = sealed ? undefined : read(readable);
    try {
      if (sealed) this.#take(JSON.parse(open(key, "data", sealed)));
      else if (old) this.#take(JSON.parse(old));
    } catch {
      renameSync(sealed ? this.path : readable, join(folder, `contributions.damaged-${Date.now()}`));
    }
    if (old) this.#save();
    rmSync(readable, { force: true });
  }

  #take({ repos, issues, plans = {}, usage = [], ai, setups = {}, chats = {}, counts = {}, settings = {} }) {
    this.issues = issues.map(cutOff);
    this.repos = repos;
    this.plans = plans;
    this.usage = usage;
    this.setups = setups;
    this.chats = chats;
    this.counts = counts;
    if (ai) this.ai = ai;
    for (const name of Object.keys(SETTINGS)) if (SETTINGS[name].includes(settings[name])) this.settings[name] = settings[name];
  }

  #save() {
    const { repos, issues, plans, usage, ai, setups, chats, counts, settings } = this;
    replaceFile(this.path, seal(this.key, "data", Buffer.from(JSON.stringify({ repos, issues, plans, usage, ai, setups, chats, counts, settings }))));
  }

  set(name, value) {
    if (!Object.hasOwn(SETTINGS, name) || !SETTINGS[name].includes(value)) throw new Error("That is not a setting");
    this.settings[name] = value;
    this.#save();
  }

  setAi(changes) {
    const next = { ...this.ai, ...changes };
    if (!next.key || !next.model) next.use = "claude";
    this.ai = next;
    this.#save();
  }

  addUsage(run) {
    this.usage = record(this.usage, run);
    this.#save();
  }

  useSetup(key, name) {
    this.setups[key] = { name, used: Date.now() };
    this.#save();
  }

  forgetSetups(keys) {
    for (const key of keys) delete this.setups[key];
    if (keys.length) this.#save();
  }

  /** Keeps a project's conversation, unless the project was removed meanwhile. */
  setChat(repo, messages) {
    if (!this.repos.includes(repo)) return;
    this.chats[repo] = messages;
    this.#save();
  }

  addRepo(name) {
    if (this.repos.some(repo => repo.toLowerCase() === name.toLowerCase())) return;
    this.repos.push(name);
    this.#save();
  }

  removeRepo(name) {
    this.repos = this.repos.filter(repo => repo !== name);
    this.issues = this.issues.filter(issue => issue.repo !== name);
    delete this.notes[name];
    delete this.chats[name];
    delete this.counts[name];
    this.#save();
  }

  /** Brings a repo's issues up to date, keeping ratings and skips where nothing changed. */
  syncIssues(repo, found, complete = true, counts, open) {
    if (counts) this.counts[repo] = counts;
    const fresh = new Map(found.map(issue => [issue.id, issue]));
    const merged = [];
    for (const old of this.issues) {
      const now = fresh.get(old.id);
      fresh.delete(old.id);
      if (!now) {
        if (old.repo !== repo || !complete) merged.push(old);
        else if (old.fix || unfinished(old)) merged.push({ ...old, gone: true });
        continue;
      }
      const claim = joined(old, now, open);
      const same = old.title === now.title && old.body === now.body && String(old.aiQuotes) === String(now.aiQuotes);
      if (old.status === "skipped") merged.push({ ...old, ...now, status: "skipped", before: old.fix ? old.before : now.status, ...claim });
      else if (old.fix?.commit || unfinished(old)) merged.push({ ...old, gone: false, ...claim });
      else if (old.ease && same && now.status === "unrated") merged.push({ ...old, ...now, status: old.status, gone: false, ...claim });
      else merged.push({ ...now, ...claim });
    }
    this.issues = [...merged, ...fresh.values()];
    this.#save();
  }

  updateIssue(id, changes) {
    const issue = this.issues.find(item => item.id === id);
    if (!issue) return;
    Object.assign(issue, changes);
    this.#save();
  }
}
