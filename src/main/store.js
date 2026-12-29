import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export class Store {
  repos = [];
  issues = [];
  notes = {};
  plans = {};

  constructor(folder) {
    mkdirSync(folder, { recursive: true });
    this.path = join(folder, "contributions.json");
    try {
      const saved = JSON.parse(readFileSync(this.path, "utf8"));
      this.repos = saved.repos;
      this.issues = saved.issues.map(issue => issue.status === "solving" || issue.status === "waiting" ? { ...issue, status: "queued" } : issue);
      this.plans = saved.plans ?? {};
    } catch (error) {
      if (error.code !== "ENOENT") renameSync(this.path, join(folder, `contributions.damaged-${Date.now()}.json`));
    }
  }

  #save() {
    writeFileSync(`${this.path}.tmp`, JSON.stringify({ repos: this.repos, issues: this.issues, plans: this.plans }), { mode: 0o600 });
    renameSync(`${this.path}.tmp`, this.path);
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
    this.#save();
  }

  /** Brings a repo's issues up to date, keeping ratings and skips where nothing changed. */
  syncIssues(repo, found, complete = true) {
    const fresh = new Map(found.map(issue => [issue.id, issue]));
    const merged = [];
    for (const old of this.issues) {
      const now = fresh.get(old.id);
      fresh.delete(old.id);
      if (!now) {
        if (old.repo !== repo || !complete) merged.push(old);
        else if (old.fix || old.status === "solving") merged.push({ ...old, gone: true });
        continue;
      }
      const same = old.title === now.title && old.body === now.body && String(old.aiQuotes) === String(now.aiQuotes);
      if (old.status === "skipped") merged.push({ ...old, ...now, status: "skipped", before: old.fix ? old.before : now.status });
      else if (old.fix?.commit || old.status === "solving") merged.push({ ...old, gone: false });
      else if (old.ease && same && now.status === "unrated") merged.push({ ...old, ...now, status: old.status, gone: false });
      else merged.push(now);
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
