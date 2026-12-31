const LIMIT = 100_000;
const MAX_ASKED = 6;
export const inTeam = association => ["OWNER", "MEMBER", "COLLABORATOR"].includes(association);
/** How a pull request says what it solves: "Fixes #5". */
const SOLVES = /\b(close[sd]?|fix(es|ed)?|resolve[sd]?)[:\s]{1,3}$/i;
/** How an issue says where it was solved: "Implemented in PR #5". */
const SOLVED = /\b(implemented|fixed|solved|resolved|addressed|done|completed|closed)\s+(in|by|with|via)\b[^.\n]{0,25}$/i;

/** The issues and pull requests of this project that a text names, each with whether it says that one solves the other. */
export function named(text, repo, solving) {
  const name = repo.replace(/[.]/g, "\\.");
  const pattern = new RegExp(`(?:(?<![\\w/-])#|(?<![\\w-])(?:https?://(?:www\\.)?github\\.com/)?${name}(?:#|/(?:issues|pull)/))(\\d{1,9})\\b`, "gi");
  const found = new Map();
  const read = String(text ?? "").slice(0, LIMIT);
  for (const match of read.matchAll(pattern)) {
    const number = Number(match[1]);
    found.set(number, found.get(number) || solving.test(read.slice(Math.max(0, match.index - 60), match.index)));
  }
  return found;
}

const textOf = ({ title, body }) => `${title}\n${body ?? ""}`;
const about = (pull, solves) => ({
  number: pull.number, title: String(pull.title ?? "").slice(0, 200), by: pull.user?.login ?? "someone",
  state: pull.pull_request?.merged_at ? "merged" : pull.state === "closed" ? "closed" : "open", solves: Boolean(solves),
});

/** The open pull requests that belong to each issue, as far as the texts of both say. */
export function openPulls(issues, pulls, repo) {
  const found = new Map(), byNumber = new Map(pulls.map(pull => [pull.number, pull]));
  const add = (issue, pull, solves) => {
    const list = found.get(issue) ?? found.set(issue, new Map()).get(issue);
    list.set(pull.number, about(pull, solves || list.get(pull.number)?.solves));
  };
  for (const pull of pulls) for (const [issue, solves] of named(textOf(pull), repo, SOLVES)) add(issue, pull, solves);
  for (const issue of issues) {
    for (const [number, solves] of named(issue.body, repo, SOLVED)) if (byNumber.has(number)) add(issue.number, byNumber.get(number), solves);
  }
  return new Map([...found].map(([issue, list]) => [issue, [...list.values()]]));
}

/** Asks GitHub about one issue: every pull request that names it, or that it or its comments name, also merged and closed ones. */
export async function pullsOf(github, repo, number) {
  const [issue, events] = await Promise.all([github.issue(repo, number), github.timeline(repo, number)]);
  const found = new Map();
  for (const { event, source } of events) {
    const pull = event === "cross-referenced" && source?.issue;
    if (!pull?.pull_request || pull.repository && pull.repository.full_name?.toLowerCase() !== repo.toLowerCase()) continue;
    found.set(pull.number, about(pull, named(textOf(pull), repo, SOLVES).get(number)));
  }
  const said = new Map();
  for (const text of [issue.body, ...events.filter(({ event }) => event === "commented").map(({ body }) => body)]) {
    for (const [other, solves] of named(text, repo, SOLVED)) if (other !== number) said.set(other, said.get(other) || solves);
  }
  for (const [other, solves] of said) if (solves && found.has(other)) found.get(other).solves = true;
  // What the text says was done there is worth a question first.
  const unknown = [...said].filter(([other]) => !found.has(other)).sort((a, b) => b[1] - a[1]).slice(0, MAX_ASKED);
  await Promise.all(unknown.map(async ([other, solves]) => {
    const item = await github.issue(repo, other).catch(error => {
      if (error.status !== 404 && error.status !== 410) throw error;
    });
    if (item?.pull_request) found.set(other, about(item, solves || named(textOf(item), repo, SOLVES).get(number)));
  }));
  const replied = events.some(({ event, author_association, user }) => event === "commented" && inTeam(author_association) && user?.type !== "Bot");
  return { closed: issue.state === "closed", pulls: [...found.values()], replied };
}

/** Joins what was known about an issue's pull requests with what a check of the whole project found. open holds the numbers of all open ones, if they are known. */
export function joined(old, now, open) {
  const fresh = now.pulls ?? [];
  const kept = (old.pulls ?? []).filter(pull => !fresh.some(({ number }) => number === pull.number));
  const still = kept.filter(({ state, number }) => state !== "open" || !open || open.includes(number));
  const changed = still.length < kept.length || now.linked && !old.linked;
  return { pulls: [...fresh, ...still], linked: now.linked, asked: changed ? undefined : old.asked };
}

/**
 * Whether someone has done the work on this issue already.
 * kind is open, merged, linked (GitHub knows of one, but not which), tried (closed without being merged), free (asked, none found) or unknown.
 */
export function claimOf({ pulls = [], linked, asked, fix }) {
  const others = pulls.filter(pull => !pull.mine && pull.number !== fix?.pull?.number);
  const pick = (kind, wanted) => {
    const pull = others.filter(wanted).sort((a, b) => b.solves - a.solves || b.number - a.number)[0];
    return pull && { kind, pull, taken: kind !== "tried" };
  };
  return pick("open", ({ state }) => state === "open") ?? pick("merged", ({ state, solves }) => state === "merged" && solves)
    ?? (linked && !asked ? { kind: "linked", taken: true } : undefined) ?? pick("tried", ({ state }) => state === "closed")
    ?? { kind: asked ? "free" : "unknown", taken: false };
}

export function duplicate({ kind, pull }) {
  if (kind === "linked") return "GitHub shows a pull request for this issue, so yours would probably be a duplicate.";
  return `Pull request #${pull.number} by ${pull.by} ${kind === "merged" ? "was already merged" : "is already open"} for this issue, so yours would probably be a duplicate.`;
}
