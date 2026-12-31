import { $, api, attempt, button, make, onSubmit, redraw, row, sheet, tag, tile } from "./dom.js";
import { claimBox } from "./claim.js";
import { arrive, cheer, countUp } from "./motion.js";
import { stats } from "./usage.js";

const SHOWN = 10;
const ago = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const drafts = new Map();
let found, busy = false, drawn;
/** The parts of the send page that change when GitHub answers. */
let place, tick, anyway, submit;

function when(time) {
  const days = Math.round((Date.parse(time) - Date.now()) / 86_400_000);
  return Math.abs(days) < 7 ? ago.format(days, "day") : Math.abs(days) < 60 ? ago.format(Math.round(days / 7), "week") : ago.format(Math.round(days / 30), "month");
}

function mark({ state, draft, checks, review }) {
  if (state === "merged") return tag("Merged", "good");
  if (state === "closed") return tag("Closed");
  if (review === "changes_requested") return tag("Changes requested", "warm");
  if (checks === "failure" || checks === "error") return tag("Checks failed", "bad");
  if (checks === "pending" || checks === "expected") return tag("Checks running", "warm");
  if (review === "approved") return tag("Approved", "good");
  return tag(draft ? "Draft" : "Waiting for review");
}

const line = (pull, detail, text = "View", kind = "plain") => row({ title: pull.title, detail, key: `${pull.repo} ${pull.number}`, repo: pull.repo },
  text === "View" && mark(pull), button(text, () => attempt(() => api.viewPull(pull.repo, pull.number)), kind));
const where = ({ repo, number }) => `${repo} #${number}`;

function signIn() {
  return [
    make("div", { className: "sheet pad" },
      make("h3", {}, "Connect GitHub"),
      make("p", { className: "quiet" }, "The app uses the sign-in of GitHub’s own command line tool, so you never type your GitHub password here."),
      make("ol", { className: "how" },
        make("li", {}, "Install it. In the terminal of this app, type ", make("code", {}, navigator.platform.startsWith("Win") ? "winget install GitHub.cli" : navigator.platform.startsWith("Mac") ? "brew install gh" : "gh --version"), " or download it from its site."),
        make("li", {}, "Close this app and open it again."),
        make("li", {}, "In the terminal, type ", make("code", {}, "gh auth login"), " and follow the steps in your browser."),
        make("li", {}, "Come back here and press Refresh.")),
      make("div", { className: "actions" }, button("Open its site", () => attempt(() => api.viewSite("gh"))))),
  ];
}

function show() {
  const lead = $("pulls-lead"), of = state => found.pulls.filter(pull => pull.state === state);
  if (!found) {
    lead.textContent = found === null ? "Connect GitHub to see your pull requests and open new ones." : "Asking GitHub.";
    return redraw($("pulls-body"), ...found === null ? signIn() : []);
  }
  const waiting = found.pulls.filter(pull => pull.reply), open = of("open").filter(pull => !pull.reply), merged = of("merged"), closed = of("closed");
  lead.textContent = waiting.length ? `${waiting.length === 1 ? "1 maintainer is" : `${waiting.length} maintainers are`} waiting for you.` : `Signed in to GitHub as ${found.login}. Nobody is waiting for you.`;
  const part = (title, rows) => rows.length ? [title && make("h2", {}, title), sheet(...rows.slice(0, SHOWN))] : [];
  redraw($("pulls-body"),
    stats([of("open").length, "open", of("open").length], [merged.length, "merged", merged.length], [closed.length, "closed", closed.length]),
    ...part("Waiting for you", waiting.map(pull => line(pull, `${where(pull)}. ${pull.reply.from}: “${pull.reply.text || "See the reply on GitHub."}”`, "Read reply", "primary"))),
    ...part("Open", open.map(pull => line(pull, `${where(pull)}. Last change ${when(pull.at)}.`))),
    ...part("Merged", merged.map(pull => line(pull, `${where(pull)}. Merged ${when(pull.at)}.`))),
    ...part("Closed", closed.map(pull => line(pull, `${where(pull)}. Closed ${when(pull.at)}.`))),
    !found.pulls.length && make("p", { className: "quiet empty" }, "No pull requests in other people’s projects yet. Approve a fix, then open its pull request from there."));
}

export async function drawPulls() {
  show();
  if (busy) return;
  busy = $("pulls-refresh").disabled = true;
  await attempt(async () => { found = await api.pulls(); });
  busy = $("pulls-refresh").disabled = false;
  if (found === undefined) $("pulls-lead").textContent = "GitHub did not answer. Press Refresh to try again.";
  else {
    show();
    arrive($("pulls-body"));
    countUp($("pulls-body").querySelectorAll("[data-count]"));
  }
}

/** Drawn once for each fix, because drawing it again would lose what is being typed. */
export function drawSend(issue, fresh, go) {
  const { id, repo, number, fix, claim } = issue;
  const warn = () => {
    place.replaceChildren(claimBox(issue, () => {}));
    anyway.hidden = !claim.taken;
    submit.textContent = claim.taken ? "Open a duplicate anyway" : "Open pull request";
    submit.className = claim.taken ? "outline" : "primary";
    if (!claim.taken) tick.checked = false;
    tick.required = claim.taken;
  };
  if (!fresh && drawn === id) return warn();
  drawn = id;
  const draft = drafts.get(id) ?? { title: fix.title || issue.title, text: fix.text };
  const title = make("input", { value: draft.title, required: true, maxLength: 256 });
  const text = make("textarea", { value: draft.text, required: true, rows: 14 });
  place = make("div");
  tick = make("input", { type: "checkbox" });
  anyway = make("label", { className: "tick" }, tick, " I have read the other pull request and still want to send mine");
  submit = make("button", { type: "submit", className: "primary" });
  warn();
  const form = make("form", { className: "send" },
    make("label", {}, "Title ", title), make("label", {}, "Description ", text), make("p", { className: "error", attributes: { role: "alert" } }),
    anyway, make("div", { className: "actions" }, submit, button("Back to the fix", () => go("review", id))),
    make("p", { className: "quiet" }, "This posts to GitHub under your name: a copy of the project in your account, a branch with this fix, and the pull request. Nothing is sent until you press the button."));
  form.addEventListener("input", () => drafts.set(id, { title: title.value, text: text.value }));
  onSubmit(form, async () => {
    await api.sendFix(id, title.value, text.value, tick.checked);
    drafts.delete(id);
    if ($("send").hidden) return;
    go("pulls");
    cheer($("pulls").querySelector("h1"));
  });
  redraw($("send"),
    button("Back to the fix", () => go("review", id), "back", { key: "back" }),
    make("header", {}, make("div", {}, make("h1", { tabIndex: -1 }, "Check the pull request"), make("p", { className: "lead" }, tile(repo, "small"), `${repo} #${number}`))),
    place,
    form,
    fix.notes && make("h2", {}, "Notes for you"),
    fix.notes && make("p", { className: "sheet pad report" }, fix.notes));
}
