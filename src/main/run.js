import { easiestFirst, statusAfterRating } from "./finder.js";

export async function checkRepos({ store, collect, rate, log, signal, batch = 25 }) {
  for (const repo of [...store.repos]) {
    signal?.throwIfAborted();
    log(`Checking ${repo}`);
    try {
      const { issues, complete } = await collect(repo);
      if (!store.repos.includes(repo)) continue;
      store.syncIssues(repo, issues, complete);
      delete store.notes[repo];
    } catch (error) {
      signal?.throwIfAborted();
      store.notes[repo] = `Could not check: ${error.message}`;
    }
  }
  const waiting = easiestFirst(store.issues.filter(issue => issue.status === "unrated"));
  for (let start = 0; start < waiting.length; start += batch) {
    signal?.throwIfAborted();
    const part = waiting.slice(start, start + batch);
    log(`Claude is rating issues ${start + 1} to ${start + part.length} of ${waiting.length}`);
    for (const rating of await rate(part)) {
      if (store.issues.find(issue => issue.id === rating.id)?.status !== "unrated") continue;
      store.updateIssue(rating.id, { ease: rating.ease, reason: rating.reason, status: statusAfterRating(rating) });
    }
  }
}
