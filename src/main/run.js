import { claimOf } from "./claims.js";
import { easiestFirst, statusAfterRating } from "./finder.js";

/** limit is how many issues of one project are rated at a time, because some projects have thousands. */
export async function checkRepos({ store, repos = [...store.repos], collect, rate, log, signal, batch = 25, limit = 100 }) {
  const known = {};
  for (const repo of repos) {
    signal?.throwIfAborted();
    log(`Checking ${repo}`);
    try {
      const { issues, complete, counts, rules, open } = await collect(repo);
      if (!store.repos.includes(repo)) continue;
      store.syncIssues(repo, issues, complete, counts, open);
      if (rules) known[repo] = rules;
      delete store.notes[repo];
    } catch (error) {
      signal?.throwIfAborted();
      store.notes[repo] = `Could not check: ${error.message}`;
    }
  }
  const waiting = easiestFirst(repos.flatMap(repo => easiestFirst(store.issues.filter(issue => issue.repo === repo && issue.status === "unrated" && !claimOf(issue).taken)).slice(0, limit)));
  for (let start = 0; start < waiting.length; start += batch) {
    signal?.throwIfAborted();
    const part = waiting.slice(start, start + batch);
    log(`Claude is rating issues ${start + 1} to ${start + part.length} of ${waiting.length}`);
    for (const rating of await rate(part, known)) {
      if (store.issues.find(issue => issue.id === rating.id)?.status !== "unrated") continue;
      store.updateIssue(rating.id, { ease: rating.ease, wanted: rating.wanted, reason: rating.reason, status: statusAfterRating(rating) });
    }
  }
}
