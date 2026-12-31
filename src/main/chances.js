import { claimOf, inTeam } from "./claims.js";

const DAY = 86_400_000;
/** People who hide that they belong to a project look like outsiders, but have many merged pull requests there. */
const REGULAR = 5;
const LONG_WAIT = 30, YEAR = 365;
const WELCOME = /^(help[- ]wanted|good[- ]first[- ]issue|contributions?[- ]welcome|accepted|approved|confirmed|triaged|up[- ]for[- ]grabs|pr[- ]welcome|ready[- ]for[- ](dev\w*|work|pr))$/i;

const mergedAt = pull => pull.pull_request?.merged_at;

/** How a project treated the pull requests of people from outside its team in the last year. days is the usual time until a merge. */
export function outsideOf(closed, open, now = Date.now()) {
  const merges = new Map();
  for (const pull of closed) if (mergedAt(pull)) merges.set(pull.user?.login, (merges.get(pull.user?.login) ?? 0) + 1);
  const outside = pull => !inTeam(pull.author_association) && pull.user?.type !== "Bot" && !(merges.get(pull.user?.login) >= REGULAR);
  const age = date => (now - Date.parse(date)) / DAY;
  const done = closed.filter(pull => outside(pull) && age(pull.closed_at) <= YEAR), merged = done.filter(mergedAt);
  const since = Math.max(0, ...done.map(pull => age(pull.closed_at)));
  const days = merged.map(pull => (Date.parse(mergedAt(pull)) - Date.parse(pull.created_at)) / DAY).sort((a, b) => a - b);
  const middle = days.length / 2;
  return {
    merged: merged.length, closed: done.length - merged.length,
    waiting: open.filter(pull => outside(pull) && age(pull.created_at) > LONG_WAIT && age(pull.created_at) <= Math.max(since, 2 * LONG_WAIT)).length,
    days: days.length ? (days[Math.floor(middle)] + days[Math.ceil(middle) - 1]) / 2 : undefined,
  };
}

const inDays = days => days < 1 ? "a day" : days < 60 ? `${Math.ceil(days)} ${Math.ceil(days) === 1 ? "day" : "days"}` : `${Math.round(days / 30)} months`;

/**
 * An estimate, from 0 to 100, of how likely a pull request for this issue is to be merged, with the reasons.
 * The project's record weighs most, because no issue is good enough for a project that merges no outside work.
 */
export function chanceOf(issue, outside, now = Date.now()) {
  if (!outside) return;
  const { labels = [], ease = 5, wanted = 5, byTeam, replied, opened, pulls = [] } = issue;
  const { merged, closed, waiting, days } = outside, all = merged + closed + waiting;
  // Three imagined pull requests keep one lucky merge from looking like a rule.
  const rate = (merged + 1.2) / (all + 3);
  const good = [], bad = [];
  let points = 2.5 * (wanted - 5) + 2 * (ease - 5);

  const label = labels.find(name => WELCOME.test(name));
  if (label) points += 12, good.push(`The maintainers labelled it “${label}”`);
  if (byTeam) points += 10, good.push("A maintainer wrote it");
  else if (replied) points += 4, good.push("A maintainer has replied to it");
  if (wanted >= 8) good.push("The project most likely wants this");
  if (wanted <= 3) bad.push("The project may not want this change");
  if (ease >= 8) good.push("It is a small, clear change");
  if (ease <= 3) bad.push("It is a large change, which is harder to review");
  if (pulls.some(({ state, mine }) => state === "closed" && !mine)) points -= 10, bad.push("An earlier pull request for it was closed without being merged");
  const years = Math.floor((now - Date.parse(opened)) / DAY / YEAR);
  if (years >= 2) points -= 8, bad.push(`It has been open for ${years} years`);

  const open = rate >= 0.5, said = `of ${all} recent pull requests from outside its team`;
  const text = all < 3 ? "This project had too few recent pull requests from outside its team to judge by"
    : open ? `This project merged ${merged} ${said}, usually within ${inDays(days)}` : `This project merged only ${merged} ${said}`;
  if (days <= 7) points += 5;
  if (days > 60) points -= 5;
  // The issue changes the odds that the project's record gives, so it cannot make up for a record near zero.
  const odds = rate / (1 - rate) * Math.exp(points / 30), score = Math.round(100 * odds / (1 + odds));
  return { score, level: score >= 55 ? "good" : score >= 25 ? "fair" : "low", good, bad, record: { text, good: open && all >= 3 } };
}

/** The free issues that are ready to fix, the best chance of a merge first. */
export function suggested(issues, counts, now = Date.now()) {
  return issues.filter(issue => issue.status === "queued" && !claimOf(issue).taken && !issue.gone)
    .map(issue => ({ id: issue.id, asked: issue.asked, chance: chanceOf(issue, counts[issue.repo]?.outside, now) }))
    .filter(({ chance }) => chance).sort((a, b) => b.chance.score - a.chance.score);
}
