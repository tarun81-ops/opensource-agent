import { outsideOf } from "./chances.js";
import { inTeam, openPulls } from "./claims.js";
import { important } from "./rules.js";

const GUIDES = ["CONTRIBUTING.md", "contributing.md", "CONTRIBUTING.rst", "CONTRIBUTING", ".github/CONTRIBUTING.md", ".github/contributing.md", "docs/CONTRIBUTING.md", "docs/contributing.md", "docs/contributing.rst"];
const POLICY_FILES = [
  ...GUIDES,
  "AI_POLICY.md", ".github/AI_POLICY.md", "AGENTS.md",
  ".github/PULL_REQUEST_TEMPLATE.md", ".github/pull_request_template.md",
];
const SERVICE_FILES = ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"];

const AI_WORDS = /\b(AI|A\.I\.|LLMs?|ChatGPT|Copilot|Claude|artificial intelligence|language models?|generative)\b/;
const BAN_WORDS = /(do(es)? not|don['’]t|will not|won['’]t|cannot|can['’]t|not) (\w+ ){0,3}(accept|allow|permit|welcome|submit|use|merge)|prohibit|forbid|banned|not (be )?(accepted|allowed|permitted|welcome)|will be (closed|rejected)/i;

const SKIP_TITLE = /dependency dashboard|\[bot\]|security|vulnerab/i;
const SKIP_LABELS = /wontfix|won't fix|duplicate|invalid|in progress|security/i;
const DISCUSS_TITLE = /bounty|proposal|propuesta|\brfc\b|roadmap|tracking issue|umbrella|\bmeta[- ]issue\b|\bepic\b|discussion|question/i;
const DISCUSS_LABELS = /bounty|question|discussion|blocked|needs[- ]?(\w+[- ])?(info|design|decision|triage|repro|review)|waiting on maintainer|no[- ]new[- ](\w+[- ])?pr\b|\bepic\b/i;

const REPRO = /reproduc|minimal example|\bMRE\b/i;
const EXPECTED = /expected|actual (result|behaviou?r|output)|instead of/i;
const FILE_PATH = /\b[\w/-]{1,100}(\.[\w/-]{1,40}){0,3}\.(pyi?|jsx?|tsx?|mjs|cjs|vue|svelte|go|rs|java|kts?|scala|rb|php|cs|fs|c|cc|cpp|h|hpp|exs?|dart|swift|p[lm]|hs|jl|md|rst|toml|json|ya?ml)\b/;
const ERROR_TEXT = /(Error|Exception)\b|Traceback|\bpanic(ked)?\b|Segmentation fault/;
const CLAIM = /(i['’]?ll|i will|can i|i['’]d like to|i would like to|let me|may i|i want to) (\w+ ){0,3}(take|work|fix|pick|handle|tackle)|working on (this|it|a fix)|assign (this |it )?(to )?me|\/assign|\/claim/i;

const READ_LIMIT = 20_000;
/** Pages of 100 issues that already have a pull request. More of them would only slow the check down. */
const TAKEN_PAGES = 3;
/** Pages of 100 finished pull requests, to see how the project treats people from outside its team. */
const DONE_PAGES = 2;

export const isClaim = comment => CLAIM.test(comment.slice(0, READ_LIMIT));

const aiSentences = text => text.slice(0, 200_000)
  .split(/(?<=[.!?])\s+|\n\s*\n|\n(?=[-*#] ?)/)
  .map(part => part.trim().replace(/\s+/g, " "))
  .filter(part => AI_WORDS.test(part));

export async function readProject(github, repo) {
  const read = paths => Promise.all(paths.map(path => github.file(repo, path)));
  const [policies, services] = await Promise.all([read(POLICY_FILES), read(SERVICE_FILES)]);
  const quotes = policies.filter(Boolean).flatMap(aiSentences);
  const guide = GUIDES.findIndex((_, index) => policies[index]);
  return {
    rules: guide < 0 ? "" : important(policies[guide], 5000),
    aiQuotes: [...new Set(quotes.map(quote => quote.slice(0, 300)))].slice(0, 8),
    aiBanned: quotes.some(quote => BAN_WORDS.test(quote)),
    needsServices: services.some(text => text !== null),
    guide: GUIDES[guide] ?? null,
  };
}

/** Returns ready, discuss or null. Null means nobody should start work on it. */
export function group(issue) {
  const labels = issue.labels.map(label => label.name).join(" ");
  if (SKIP_TITLE.test(issue.title) || SKIP_LABELS.test(labels)) return null;
  if (DISCUSS_TITLE.test(issue.title) || DISCUSS_LABELS.test(labels)) return "discuss";
  const thin = issue.title.replace(/\W/g, "").length < 12 || (issue.body ?? "").trim().length < 80;
  return thin ? "discuss" : "ready";
}

export function score(issue, needsServices = false) {
  const text = `${issue.title}\n${issue.body ?? ""}`.slice(0, READ_LIMIT);
  const points = [
    [REPRO.test(text), 3], [EXPECTED.test(text), 2], [FILE_PATH.test(text), 2], [ERROR_TEXT.test(text), 1],
    [text.includes("```"), 1], [inTeam(issue.author_association), 2],
    [issue.labels.some(label => label.name.toLowerCase() === "bug"), 1], [needsServices, -2],
  ];
  return points.reduce((sum, [applies, value]) => sum + (applies ? value : 0), 0);
}

const visible = text => text.replace(/<!--[^]*?-->/g, "").trim();
/** Some bots put only a hidden comment in the title. */
const titleOf = ({ title, body, number }) => visible(title) || visible((body ?? "").slice(0, READ_LIMIT)).split(/\r?\n/)[0].slice(0, 120) || `Issue ${number}`;

export async function collect(github, repo) {
  const { rules, ...project } = await readProject(github, repo);
  const all = `repo:${repo} is:issue is:open`, untaken = `${all} no:assignee -linked:pr`;
  const open = await github.count(all);
  const issues = await github.searchAll(untaken);
  // GitHub search stops at 1,000 results, so a missing issue proves nothing beyond that.
  const complete = issues.length < 1000;
  const free = complete ? issues.length : await github.count(untaken);
  const linked = open > free ? await github.searchAll(`${all} linked:pr`, TAKEN_PAGES) : [];
  const pulls = await github.searchAll(`repo:${repo} is:pr is:open`);
  const done = await github.searchAll(`repo:${repo} is:pr is:closed`, DONE_PAGES, "updated");
  const known = openPulls([...issues, ...linked], pulls, repo);
  const mentioned = issues.filter(issue => known.has(issue.number)).length;
  const everything = new Map([...linked.map(issue => ({ ...issue, linked: true })), ...issues].map(issue => [issue.number, issue]));
  const sorted = [...everything.values()].map(issue => ({ ...issue, title: titleOf(issue) })).flatMap(issue => {
    const kind = group(issue);
    if (!kind) return [];
    return [{
      id: `${repo}#${issue.number}`, repo, number: issue.number, title: issue.title, body: issue.body ?? "", comments: issue.comments, labels: issue.labels.map(label => label.name).slice(0, 15),
      pulls: known.get(issue.number) ?? [], linked: issue.linked, opened: issue.created_at, byTeam: inTeam(issue.author_association),
      score: score(issue, project.needsServices),
      ...project,
      status: project.aiBanned ? "by_hand" : kind === "discuss" ? "discuss" : "unrated",
    }];
  });
  const listed = sorted.filter(issue => !issue.linked && !issue.pulls.length).length;
  const counts = { open, taken: Math.max(0, open - free) + mentioned, left: issues.length - mentioned - listed, unread: free - issues.length, outside: outsideOf(done, pulls) };
  // Of more than that, GitHub search does not give all.
  return { issues: sorted, complete, counts, rules, open: pulls.length < 1000 ? pulls.map(({ number }) => number) : undefined };
}

export function statusAfterRating({ ai_rule, ready }) {
  if (ai_rule === "banned") return "by_hand";
  if (ai_rule === "unclear") return "check_ai_rule";
  return ready ? "queued" : "discuss";
}

export const easiestFirst = issues =>
  [...issues].sort((a, b) => (b.ease ?? 0) - (a.ease ?? 0) || b.score - a.score);
