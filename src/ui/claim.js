import { api, attempt, button, make, row, sheet, tag } from "./dom.js";

const TAGS = { open: ["Already being done", "warm"], merged: ["Already done", "bad"], linked: ["Has a pull request", "warm"] };
const STATES = { open: ["Open", "warm"], merged: ["Merged", "good"], closed: ["Closed, not merged"] };
/** Issues that GitHub is being asked about, or why it did not answer. */
const asking = new Set(), refused = new Map();

export const claimTag = ({ claim }) => TAGS[claim.kind] && tag(...TAGS[claim.kind]);

/** One short sentence for a list. */
export function claimLine({ claim: { kind, pull } }) {
  if (kind === "open") return `Pull request #${pull.number} by ${pull.by} is open`;
  if (kind === "merged") return `Pull request #${pull.number} by ${pull.by} was merged`;
  if (kind === "linked") return "Someone has a pull request for it";
  return kind === "tried" ? "Free. An earlier try was closed" : "No pull request yet";
}

function verdict({ claim: { kind, pull }, id }) {
  const name = pull && `Pull request #${pull.number} by ${pull.by}`;
  if (kind === "open" && pull.solves) return ["Someone is already doing this", `${name} is open and not merged yet. Yours would be a duplicate, so pick another issue.`];
  if (kind === "open") return ["Someone may already be doing this", `${name} is open and names this issue. Read it first, because yours may be a duplicate.`];
  if (kind === "merged") return ["This is probably done already", `${name} was merged. The issue is still open, but yours would probably be a duplicate.`];
  if (kind === "linked") return ["This already has a pull request", "Yours would probably be a duplicate."];
  if (kind === "tried") return ["Nobody is doing this now", `${name} was closed without being merged. Read why before you start.`];
  if (kind === "free") return ["Nobody has done this yet", "GitHub shows no pull request for this issue."];
  return ["No open pull request found so far", asking.has(id) ? "Asking GitHub to be sure." : "GitHub was not asked about this issue alone yet."];
}

export function claimBox(issue, redraw) {
  const { id, repo, pulls, claim } = issue, [title, text] = verdict(issue);
  return make("div", { className: `claim ${claim.taken ? "taken" : claim.kind === "unknown" ? "" : "free"}` },
    make("div", { className: "words" }, make("strong", {}, title), make("p", {}, text), refused.has(id) && make("p", { className: "quiet" }, refused.get(id))),
    button(asking.has(id) ? "Asking GitHub" : "Check again", () => askPulls(id, redraw, true), "plain", { key: "check again", disabled: asking.has(id) }),
    pulls.length > 0 && sheet(...pulls.map(pull => row({ title: pull.title, key: `pull ${pull.number}`, detail: `#${pull.number} by ${pull.mine ? "you" : pull.by}${pull.solves ? "" : ". Only names this issue"}` },
      tag(...STATES[pull.state]), button("View", () => attempt(() => api.viewPull(repo, pull.number)), "plain")))));
}

export async function askPulls(id, redraw, again = false) {
  if (asking.has(id)) return;
  asking.add(id);
  refused.delete(id);
  try {
    await api.checkPulls(id, again);
  } catch (error) {
    refused.set(id, `GitHub could not be asked. ${error.message}`);
  }
  asking.delete(id);
  redraw();
}
