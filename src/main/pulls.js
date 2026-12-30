import { setTimeout as sleep } from "node:timers/promises";
import { isRepo } from "./github.js";

const PERSON = "author { login __typename } authorAssociation";
export const QUERY = `query ($search: String!) {
  search(query: $search, type: ISSUE, first: 60) {
    nodes {
      ... on PullRequest {
        number title state isDraft updatedAt mergedAt closedAt reviewDecision
        repository { nameWithOwner }
        comments(last: 10) { nodes { ${PERSON} bodyText createdAt } }
        reviews(last: 10) { nodes { ${PERSON} state bodyText submittedAt comments(first: 1) { nodes { bodyText } } } }
        commits(last: 1) { nodes { commit { committedDate statusCheckRollup { state } } } }
      }
    }
  }
}`;
const MAINTAINERS = ["OWNER", "MEMBER", "COLLABORATOR"];
const MAX_TITLE = 256;
const MAX_TEXT = 60_000;
const ONE_AT_A_TIME = 1;

function lastWord({ comments, reviews }, login) {
  const said = [
    ...(comments?.nodes ?? []).map(item => ({ ...item, at: item.createdAt, text: item.bodyText })),
    ...(reviews?.nodes ?? []).map(item => ({ ...item, at: item.submittedAt, text: item.bodyText || item.comments?.nodes[0]?.bodyText || (item.state === "CHANGES_REQUESTED" ? "Changes are requested." : "") })),
  ].filter(({ author, at }) => at && author?.__typename !== "Bot").sort((a, b) => a.at.localeCompare(b.at));
  const last = said.at(-1);
  return last && last.author?.login !== login && MAINTAINERS.includes(last.authorAssociation) && last.state !== "APPROVED" ? last : null;
}

/** What a person wants to know about each of their pull requests. */
export function readPulls(data, login) {
  return (data.search?.nodes ?? []).filter(pull => pull?.number && isRepo(pull.repository?.nameWithOwner)).map(pull => {
    const { commit } = pull.commits?.nodes[0] ?? {};
    const word = pull.state === "OPEN" ? lastWord(pull, login) : null;
    // A new commit after the reply is an answer to it.
    const reply = word && !(commit?.committedDate > word.at) ? { from: word.author?.login ?? "someone", text: word.text.trim().slice(0, 240), at: word.at } : null;
    return {
      repo: pull.repository.nameWithOwner, number: pull.number, title: pull.title, state: pull.state.toLowerCase(), draft: pull.isDraft, reply,
      checks: commit?.statusCheckRollup?.state?.toLowerCase() ?? null, review: pull.reviewDecision?.toLowerCase() ?? null, at: pull.mergedAt ?? pull.closedAt ?? pull.updatedAt,
    };
  }).sort((a, b) => b.at.localeCompare(a.at));
}

export async function listPulls(github) {
  const { login } = await github.me();
  const data = await github.graphql(QUERY, { search: `is:pr is:public author:${login} -user:${login} sort:updated-desc` });
  return { login, pulls: readPulls(data, login) };
}

export function checkText(title, text) {
  const heading = String(title ?? "").trim(), body = String(text ?? "").trim();
  if (!heading || heading.length > MAX_TITLE || /[\r\n]/.test(heading)) throw new Error("Write a title on one line, at most 256 characters");
  if (!body || body.length > MAX_TEXT) throw new Error("Write a description");
  if (!/\bAI\b|\bClaude\b/i.test(body)) throw new Error("Say in the description that AI was used. Projects expect that.");
  return { title: heading, text: body };
}

/** Sends one approved fix: a copy of the project under the person's name, a branch with one commit, and the pull request. */
export async function sendPull({ github, copies, repo, number, fix, title, text, log = () => {}, wait = sleep }) {
  const me = await github.me();
  log("Checking the issue once more");
  const [project, issue, open] = [await github.repo(repo), await github.issue(repo, number), await github.searchAll(`is:pr is:open author:${me.login} repo:${repo}`)];
  if (project.archived) throw new Error("This project is archived, so it takes no pull requests");
  if (issue.state !== "open") throw new Error("This issue has been closed, so a pull request is no longer needed");
  const branch = `fix/issue-${number}-${fix.commit.slice(0, 7)}`;
  const own = repo.split("/")[0].toLowerCase() === me.login.toLowerCase();
  const head = `${me.login}:${branch}`;
  const earlier = (await github.pullsFrom(repo, head))[0];
  if (earlier) return { number: earlier.number, at: Date.now() };
  if (open.length >= ONE_AT_A_TIME) throw new Error(`You already have an open pull request in this project, #${open[0].number}. Wait until it is merged or closed, so the maintainers are not flooded.`);
  let target = repo;
  if (!own) {
    log("Making your copy of the project on GitHub");
    target = (await github.fork(repo)).full_name;
    if (!isRepo(target) || target.split("/")[0].toLowerCase() !== me.login.toLowerCase()) throw new Error("GitHub made the copy in an unexpected place, so nothing was sent");
  }
  const commit = await copies.signed(repo, fix, { name: me.name || me.login, email: `${me.id}+${me.login}@users.noreply.github.com` }, title);
  log("Sending the fix to your copy");
  for (let attempt = 0; ; attempt++) {
    try {
      await copies.push(repo, target, commit, branch, github.token);
      break;
    } catch (error) {
      if (error.stderr === undefined) throw error;
      const said = String(error.stderr);
      if (/workflow/.test(said) && /scope/.test(said)) throw new Error("GitHub needs one more permission for this project. Run this in a terminal, then try again: gh auth refresh -s workflow");
      // A new copy takes GitHub a moment.
      if (attempt === 5 || !/not found|could not read|unable to access/i.test(said)) throw new Error(`The fix could not be sent. ${said.trim().split("\n").at(-1).slice(0, 200)}`.trim());
      await wait(3000);
    }
  }
  log("Opening the pull request");
  const made = await github.openPull(repo, { title, body: text, head, base: project.default_branch, maintainer_can_modify: true });
  return { number: made.number, at: Date.now() };
}
