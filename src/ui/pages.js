import { drawAi, setUpAi } from "./ai.js";
import { $, api, attempt, button, coded, make, onSubmit, redraw, row, sheet, tag, tell, tile } from "./dom.js";
import { bestFirst, canStart, chanceBox, chanceLine, chanceTag } from "./chance.js";
import { askPulls, claimBox, claimLine, claimTag } from "./claim.js";
import { Dial } from "./dial.js";
import { clock, keepPlace, liveView, pastView, STAGES, updateLive } from "./live.js";
import { arrive, bump, cheer, opened } from "./motion.js";
import { drawPulls, drawSend } from "./pulls.js";
import { drawReview } from "./review.js";
import { drawStorage, setUpStorage } from "./storage.js";
import { setTheme, theme } from "./theme.js";
import { drawUsage } from "./usage.js";

const SHOWN = 30, SUGGESTED = 10;
const REASONS = {
  unrated: "This has not been rated yet. The app rates up to 100 issues of a project at a time, the most promising first. Check for new issues to rate more.",
  discuss: "The maintainers or the reporter need to say more before anyone writes code.",
  by_hand: "This project does not accept AI-written code, so the app writes no fix for it. You can write one yourself.",
  check_ai_rule: "This project’s rule about AI is not clear. Read its guide or ask the maintainers first.",
  skipped: "You set this issue aside.",
  waiting: "Waiting for its turn. It starts by itself when another fix is done. Settings says how many run at the same time.",
};
const GROUPS = [
  ["ready", "Free to fix", ["fixed", "solving", "waiting", "stuck", "queued", "unrated"]],
  ["taken", "Already has a pull request", []],
  ["discuss", "Needs discussion", ["discuss"]],
  ["aside", "Set aside", ["check_ai_rule", "by_hand", "skipped"]],
];
const LABELS = {
  fixed: ["Fix ready", "good"], sent: ["Pull request open", "good"], solving: ["Working", "warm working"], waiting: ["Next in line", "warm"], stuck: ["No fix this time", "bad"],
  unrated: ["Not rated"], discuss: ["Needs discussion"], by_hand: ["AI not allowed", "bad"], check_ai_rule: ["AI rule unclear", "warm"], skipped: ["Set aside"],
};
/** What the person has started or set aside stays where it was, also when someone else is doing the same. */
const OWN = ["fixed", "solving", "waiting", "stuck", "skipped"];
const groupOf = issue => issue.claim.taken && !OWN.includes(issue.status) ? "taken" : GROUPS.find(([, , statuses]) => statuses.includes(issue.status))[0];
const TABS = [["best", "Best chance"], ...GROUPS];
const NAV = { issue: "issues", review: "issues", send: "pulls" };

export let state = { repos: [], issues: [], lives: [] };
let page = "home", issueId = null, group = "ready", only = "", shown = SHOWN, openProject = () => {}, chatAbout = () => {}, askAbout = () => {};
const open = new Set();

const issueById = id => state.issues.find(issue => issue.id === id);
const label = issue => groupOf(issue) === "taken" && claimTag(issue) || tag(...issue.status === "queued" ? (issue.ease >= 8 ? ["Easy", "good"] : issue.ease >= 4 ? ["Medium", "warm"] : ["Hard"]) : LABELS[issue.fix?.pull ? "sent" : issue.status]);
const liveOf = id => state.lives.find(live => live.id === id);
const stepOf = live => live?.entries.findLast(entry => entry.kind === "step")?.text;
const place = issue => `${issue.repo} #${issue.number}`;
const about = issue => ({ title: issue.title, key: issue.id, repo: issue.repo, open: () => openIssue(issue) });
const count = (number, one, many) => `${number} ${number === 1 ? one : many}`;

export function go(next, id = issueId) {
  page = next;
  issueId = id;
  for (const section of document.querySelectorAll("#app > main > section")) section.hidden = section.id !== page;
  for (const item of document.querySelectorAll("nav [data-page]")) {
    if (item.dataset.page === (NAV[page] ?? page)) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  $("app").classList.toggle("narrow", page === "workspace");
  if (["issue", "review", "send"].includes(page) && issueById(id)) chatAbout(issueById(id).repo);
  $("app").querySelector("main").scrollTop = 0;
  moveMark();
  opened(() => drawPage(true));
  arrive($(page));
  $(page).querySelector("h1")?.focus();
}
function moveMark() {
  const item = document.querySelector("nav [aria-current]");
  if (!item) return;
  $("mark").style.translate = `0 ${item.offsetTop}px`;
  $("mark").style.height = `${item.offsetHeight}px`;
}

/** What the side bar says about each page, and the projects with a mark on the ones being worked on. */
function drawNav() {
  const of = (...statuses) => state.issues.filter(issue => statuses.includes(issue.status));
  const needs = of("fixed").filter(issue => !issue.fix.approved).length + of("stuck").length;
  for (const [id, value] of [["home", needs], ["issues", state.issues.filter(canStart).length]]) {
    const badge = $(`${id}-badge`), text = value ? String(value) : "";
    badge.hidden = !value;
    if (badge.textContent === text) continue;
    badge.textContent = text;
    if (text) bump(badge);
  }
  redraw($("places"), ...state.repos.length ? [make("h2", {}, "Projects"), ...state.repos.map(({ name }) => {
    const busy = state.lives.some(({ id }) => issueById(id)?.repo === name);
    const label = `Show ${name}${busy ? ", a fix is being written" : ""}`;
    return make("button", { type: "button", key: `place ${name}`, title: name, attributes: { "aria-label": label }, onclick: () => page === "workspace" ? openProject(name) : showIssuesOf(name) },
      tile(name, busy ? "small at-work" : "small"), make("span", { className: "name" }, name.split("/")[1]));
  })] : []);
}
function showIssuesOf(name) {
  only = name;
  group = "ready";
  shown = SHOWN;
  go("issues");
}
const openIssue = issue => go(issue.status === "fixed" ? "review" : "issue", issue.id);

function keptOpen(key, summary, ...content) {
  const details = make("details", { open: open.has(key) }, make("summary", { key }, summary), ...content);
  details.addEventListener("toggle", () => details.open ? open.add(key) : open.delete(key));
  return details;
}

function addForm(id) {
  const input = make("input", { id, placeholder: "owner/name or a GitHub link", autocomplete: "off", spellcheck: false, required: true });
  const form = make("form", { className: "add" }, make("label", {}, "GitHub project ", input), make("button", { type: "submit", className: "primary" }, "Add"), make("p", { className: "error", attributes: { role: "alert" } }));
  onSubmit(form, async () => {
    await api.addRepo(input.value);
    input.value = "";
  });
  return form;
}

const homeMiddle = { value: make("strong", { className: "clock" }), name: make("span", { className: "quiet" }) };
let homeDial;

/** The dial on the Home page: what is ready when nothing runs, and the clock of the first fix while any is written. */
function turnDial() {
  if (!homeDial || page !== "home" || $("app").hidden) return;
  const { lives: [live], checking, issues } = state;
  if (live) {
    const time = live.time + performance.now() - live.received;
    homeMiddle.value.textContent = clock(time);
    homeMiddle.name.textContent = STAGES[live.stage] ?? "Starting";
    return homeDial.set({ stage: live.stage, seconds: time / 1000 });
  }
  const ready = issues.filter(canStart).length;
  homeMiddle.value.textContent = String(ready);
  homeMiddle.name.textContent = checking ? "Checking issues" : "ready to fix";
  homeDial.set({ busy: checking });
}

function drawHome() {
  const of = status => state.issues.filter(issue => issue.status === status);
  const review = of("fixed").filter(issue => !issue.fix.approved), stuck = of("stuck"), kept = of("fixed").filter(issue => issue.fix.approved && !issue.fix.pull);
  const needs = review.length + stuck.length, empty = !state.repos.length;
  const solving = of("solving"), working = [...solving, ...of("waiting")], best = bestFirst(state.issues).slice(0, 3), next = best.length ? best : state.issues.filter(canStart).slice(0, 3);
  $("home-title").textContent = empty ? "Add your first project" : needs ? count(needs, "thing needs you", "things need you") : solving.length > 1 ? `Writing ${solving.length} fixes` : solving.length ? "Writing a fix" : working.length ? "A fix is waiting" : "Nothing needs you right now";
  $("home-lead").textContent = empty ? "The app reads its open issues and finds the ones you can fix."
    : solving.length > 1 ? `In ${new Intl.ListFormat("en").format(solving.map(({ repo }) => repo))}.`
    : working.length ? `${stepOf(state.lives[0]) ?? (state.message || "A fix is being written")}`.replace(/\.?$/, ".") : next.length ? "Choose an issue below to start on it." : "Check for new issues to find something to fix.";
  $("home-add").hidden = !empty;
  $("start").hidden = empty;
  turnDial();
  const part = (title, rows) => rows.length ? [title && make("h2", {}, title), sheet(...rows)] : [];
  redraw($("home-lists"),
    ...part("", [
      ...review.map(issue => row({ ...about(issue), detail: `${place(issue)}. The fix is written and its tests pass.` }, button("Review fix", () => openIssue(issue), "primary"))),
      ...stuck.map(issue => row({ ...about(issue), detail: `${place(issue)}. No fix this time.` }, button("See why", () => openIssue(issue)))),
    ]),
    ...part("Working now", working.map(issue => row({ ...about(issue), detail: [place(issue), stepOf(liveOf(issue.id)) ?? "Waiting for its turn"].join(". ") },
      button("Pause", () => attempt(() => api.pauseFix(issue.id)), "plain", { key: `pause ${issue.id}`, attributes: { "aria-label": `Pause ${place(issue)}` } }),
      button(liveOf(issue.id) ? "Watch" : "Open", () => openIssue(issue), liveOf(issue.id) ? "primary" : "outline")))),
    ...part("Approved", kept.map(issue => row({ ...about(issue), detail: place(issue) }, button("Open pull request", () => go("send", issue.id))))),
    ...part(best.length ? "Best chance to be merged" : "Easiest next", next.map(issue => row({ ...about(issue), detail: best.length ? `${place(issue)}. ${chanceLine(issue)}.` : place(issue) }, best.length ? chanceTag(issue) : label(issue), button("Open", () => openIssue(issue), "plain opens")))));
}

/** GitHub shows more issues than the list, so this says where the others went. */
function tally({ name, note, counts }) {
  const listed = state.issues.filter(issue => issue.repo === name && !issue.claim.taken).length;
  if (note) return note;
  if (!counts) return listed ? count(listed, "free issue", "free issues") : state.checking ? "Reading its issues now" : "Not checked yet";
  const { open, taken, left, unread } = counts, number = value => value.toLocaleString("en");
  return [
    `${count(listed, "free issue", "free issues")} here. GitHub has ${number(open)} open:`,
    `${new Intl.ListFormat("en").format([
      `${number(taken)} already ${taken === 1 ? "has" : "have"} someone or a pull request`,
      left && `${number(left)} left out (security, duplicate or declined)`, unread && `${number(unread)} older ones not read`,
    ].filter(Boolean))}.`,
  ].join(" ");
}

function bestLead([{ chance }], alone) {
  const first = alone ? `${chance.record.text}.` : "The free issues with the best chance of a merge first. It is an estimate.";
  return chance.level === "low" ? `${first} A project that merges more work from outside gives you a better chance.` : first;
}

function drawIssues() {
  if (!state.repos.some(({ name }) => name === only)) only = "";
  const names = ["", ...state.repos.map(({ name }) => name)];
  if (String([...$("only").options].map(({ value }) => value)) !== String(names)) $("only").replaceChildren(...names.map(name => make("option", { value: name }, name || "All projects")));
  $("only").value = only;
  $("only").hidden = state.repos.length < 2;
  const here = state.issues.filter(issue => !only || issue.repo === only), best = bestFirst(here).slice(0, SUGGESTED);
  const members = TABS.map(([id]) => id === "best" ? best : here.filter(issue => groupOf(issue) === id));
  const alone = only || state.repos.length === 1;
  $("issues-lead").textContent = group === "best" && best.length ? bestLead(best, alone) : only || state.repos.length === 1 ? tally(state.repos.find(({ name }) => name === only) ?? state.repos[0]) : state.repos.length ? `Easiest first, from ${count(state.repos.length, "project", "projects")}.` : "Add a project to see its issues.";
  redraw($("groups"), ...TABS.map(([id, name], index) => make("button", { type: "button", onclick: () => { group = id; shown = SHOWN; drawIssues(); }, key: id, attributes: { "aria-pressed": String(id === group) } }, name, make("span", { className: "count" }, String(members[index].length)))));
  const list = members[TABS.findIndex(([id]) => id === group)];
  const ordered = group === "ready" ? list.toSorted((a, b) => Math.min(GROUPS[0][2].indexOf(a.status), 4) - Math.min(GROUPS[0][2].indexOf(b.status), 4)) : list;
  redraw($("issue-list"),
    ordered.length ? sheet(...ordered.slice(0, shown).map(issue => row({ ...about(issue), detail: `${place(issue)}. ${group === "best" ? chanceLine(issue, alone) : issue.fix?.pull ? "Yours is open" : claimLine(issue)}.` }, group === "best" ? chanceTag(issue) : label(issue), button("Open", () => openIssue(issue), "plain opens"))))
      : make("p", { className: "quiet empty" }, state.checking ? "Still checking. Issues appear here as soon as they are read." : group === "best" && state.repos.length ? "Press “Check for new issues”, and the app reads which projects merge work from outside and suggests issues here." : state.repos.length ? "There is nothing here. Press “Check for new issues” to look again." : "No issues yet."),
    ordered.length > shown && button(`Show ${Math.min(SHOWN, ordered.length - shown)} more`, () => { shown += SHOWN; drawIssues(); }, "outline", { key: "more" }));
  redraw($("projects"), state.repos.length ? sheet(...state.repos.map(repo => row({ title: repo.name, detail: tally(repo), key: repo.name, repo: repo.name },
    state.repos.length > 1 && button("Show issues", () => showIssuesOf(repo.name)),
    button("Open in workspace", () => openProject(repo.name)),
    button("Remove", () => attempt(() => api.removeRepo(repo.name)), "plain", { title: "Removes it from this list. Its folder stays on your computer." }))))
    : make("p", { className: "quiet empty" }, "No projects yet."));
}

let draft = {};
function hintBox({ id, hint = "" }) {
  if (draft.id !== id) draft = { id, text: hint };
  return make("textarea", { key: "hint", rows: 3, maxLength: 2000, value: draft.text, oninput: event => { draft.text = event.target.value; }, placeholder: "Such as: the cause is in src/cache.py, or: run the tests with tox" });
}

/** Asks first. Says whether the fix was deleted. */
function deleteFix(issue) {
  if (!confirm(`Delete the fix for ${place(issue)}? You cannot get it back. The issue returns to the list, and you can work on another one in this project.`)) return false;
  return attempt(async () => { await api.deleteFix(issue.id); return true; });
}

/** Shown in place of the start button while the project has another fix, with the ways to free it. */
function blockedBox({ repo }, other) {
  const written = other.status === "fixed";
  return make("div", { className: "claim taken" },
    make("div", { className: "words" }, make("strong", {}, `${repo} already has a fix, for #${other.number}`),
      make("p", {}, ...coded(other.title)),
      make("p", {}, written ? "A project gets one fix at a time. Set that one aside to keep it for later, or delete it, and you can start here."
        : "A project gets one fix at a time. Pause that one to start here. If you go back to it later, it starts from the beginning.")),
    make("div", { className: "actions" },
      button(`Open #${other.number}`, () => openIssue(other)),
      ...written ? [
        button("Set it aside", () => attempt(() => api.setSkipped(other.id, true))),
        button("Delete that fix", () => deleteFix(other)),
      ] : [button("Pause it", () => attempt(() => api.pauseFix(other.id)))]));
}

const redoBox = issue => [
  make("h2", {}, "Write it again"),
  make("p", { className: "quiet" }, "Claude starts over from the project’s newest code and follows its rules. This fix stays until a new one is ready."),
  make("label", {}, "What should be different, if anything", hintBox(issue)),
  make("div", { className: "actions" }, button("Redo fix", () => attempt(async () => { await api.redoFix(issue.id, draft.text); draft = {}; }), "outline")),
];

function drawIssue() {
  const issue = issueById(issueId);
  if (!issue) return go("issues");
  const { id, status, repo, fix, begun, halt } = issue;
  const parts = [], other = ["stuck", "queued"].includes(status) && issueById(issue.blocker);
  if (other) parts.push(blockedBox(issue, other));
  else if (status === "stuck") {
    parts.push(
      make("h2", {}, "Try again"),
      make("label", {}, "A hint for Claude, if you have one", hintBox(issue)),
      make("div", { className: "actions" }, button("Try again", () => attempt(async () => { await api.fixIssue(id, draft.text, false, issue.claim.taken); draft = {}; }), "primary")));
  }
  if (status === "queued" && !other) parts.push(
    halt && make("p", { className: "notice", attributes: { role: "alert" } }, `The fix stopped. ${halt}`),
    begun && make("p", { className: "quiet" }, `${halt ? "It" : "A fix for this was started and then paused. It"} can go on from there.`),
    make("div", { className: "actions" }, button(begun ? "Continue the fix" : issue.claim.taken ? "Write a fix anyway" : "Write the fix", () => attempt(() => api.fixIssue(id, issue.hint, false, issue.claim.taken)), issue.claim.taken ? "outline" : "primary"),
      begun && button("Start again", () => attempt(() => api.fixIssue(id, issue.hint, true, issue.claim.taken)))));
  const live = status === "solving" && liveOf(id);
  if (fix?.trail) parts.unshift(keptOpen(`trail ${id}`, "How it went", ...pastView(fix.trail)));
  keepPlace(() => redraw($("issue"),
    button("Back to issues", () => go("issues"), "back"),
    make("header", {}, make("div", {}, make("h1", { tabIndex: -1 }, ...coded(issue.title)), make("p", { className: "lead" }, tile(repo, "small"), place(issue))), label(issue)),
    live ? liveView(live) : make("p", { className: "say" }, status === "solving" ? "Starting" : groupOf(issue) === "taken" ? "" : fix?.problem ?? (status === "queued" ? issue.reason : REASONS[status]) ?? ""),
    fix?.output && keptOpen(`output ${id}`, "What the tests printed", make("pre", { tabIndex: 0 }, fix.output)),
    issue.again && make("p", { className: "quiet" }, "The earlier fix is kept until a new one is ready. Pause brings it back."),
    claimBox(issue, () => drawPage()),
    canStart(issue) && issue.chance && chanceBox(issue),
    ...parts,
    make("h2", {}, "Report"),
    make("div", { className: "sheet pad report" }, issue.body || "No description"),
    issue.guide && make("p", { className: "quiet" }, `The project’s rules for contributors are in ${issue.guide}. Claude reads them before it writes a fix.`),
    make("div", { className: "actions" }, button("View on GitHub", () => attempt(() => api.viewIssue(id))),
      button("Ask Claude", () => askAbout(repo)),
      button("Open project", () => openProject(repo)),
      ["solving", "waiting"].includes(status) ? button("Pause", () => attempt(() => api.pauseFix(id)))
        : button(status === "skipped" ? "Bring back" : "Set aside", () => attempt(() => api.setSkipped(id, status !== "skipped"))))));
}

function drawSettings(fresh) {
  if (!state.settings) return;
  drawAi(state.ai, fresh);
  $("lock-after").value = String(state.settings.lockAfter);
  $("lock-sleep").checked = state.settings.lockOnSleep;
  $("at-once").value = String(state.settings.atOnce);
  $("setup-limit").value = String(state.settings.setupLimit);
  if (fresh) drawStorage();
  if (fresh) attempt(async () => {
    const found = await api.toolStatus();
    const need = (name, what, ok, missing) => row({ title: name, detail: what }, ok ? tag("Ready", "good") : tag(missing, "bad"));
    $("tools").replaceChildren(
      need("Git", "Downloads projects", found.git, "Not found"),
      need("Claude Code", "Rates issues and writes fixes with your own login", found.claude, "Not found"),
      need("Docker", "Runs each project’s tests safely", found.docker, "Not running"),
      need("GitHub", found.github ? `Signed in as ${found.github}. Opens your pull requests.` : "Opens your pull requests. The Pull requests page says how to connect it.", found.github, "Not signed in"));
  });
}

function drawPage(fresh = false) {
  if (page === "home") drawHome();
  if (page === "issues") drawIssues();
  if (page === "settings") drawSettings(fresh);
  if (page === "usage" && fresh) drawUsage();
  if (page === "pulls" && fresh) drawPulls();
  if (page === "send") {
    const issue = issueById(issueId);
    if (!issue?.fix?.approved || issue.fix.pull && fresh) return go(issue ? "review" : "issues");
    drawSend(issue, fresh, go);
  }
  if (fresh && ["issue", "review", "send"].includes(page) && issueById(issueId)) askPulls(issueId, () => drawPage());
  if (page === "issue") {
    if (issueById(issueId)?.status === "fixed") {
      go("review");
      // A note means that something is left to look at, such as a new try that found nothing.
      return issueById(issueId).fix.note ? undefined : cheer($("review").querySelector("h1"));
    }
    drawIssue();
  }
  if (page === "review") {
    const issue = issueById(issueId);
    if (issue?.status !== "fixed") return go(issue ? "issue" : "issues");
    drawReview(issue, fresh, { go, openProject, keptOpen, redoBox, deleteFix: async issue => { if (await deleteFix(issue)) showIssuesOf(issue.repo); } });
  }
}

export function draw(next) {
  state = next;
  for (const live of state.lives) live.received = performance.now();
  tell(state.message, state.failed);
  for (const [id, stop] of [["start", "Pause"], ["check", "Pause checking"]]) $(id).textContent = state.checking ? stop : "Check for new issues";
  $("check").hidden = !state.repos.length;
  drawNav();
  drawPage();
}

/** Comes several times a second while a fix is written, so it changes only what shows the progress. */
export function drawLive(live) {
  const before = liveOf(live.id);
  if (!before) return;
  live.received = performance.now();
  state.lives[state.lives.indexOf(before)] = live;
  updateLive(live);
  if (page === "home" && before.entries.length !== live.entries.length) drawHome();
}

export function setUpPages(actions) {
  ({ openProject, chatAbout, askAbout } = actions);
  for (const item of document.querySelectorAll("nav [data-page]")) item.addEventListener("click", () => go(item.dataset.page));
  homeDial = new Dial(homeMiddle.value, homeMiddle.name);
  $("home-dial").append(homeDial.element);
  setInterval(turnDial, 500);
  addEventListener("resize", moveMark);
  $("theme").value = theme;
  $("theme").addEventListener("change", () => setTheme($("theme").value));
  $("home-add").append(addForm("first-repo"));
  $("issues-add").append(addForm("repo"));
  $("show-add").addEventListener("click", () => {
    $("issues-add").hidden = !$("issues-add").hidden;
    $("show-add").setAttribute("aria-expanded", String(!$("issues-add").hidden));
    if (!$("issues-add").hidden) $("repo").focus();
  });
  setUpAi();
  setUpStorage();
  $("only").addEventListener("change", () => { only = $("only").value; shown = SHOWN; drawIssues(); });
  $("pulls-refresh").addEventListener("click", drawPulls);
  for (const id of ["start", "check"]) $(id).addEventListener("click", () => attempt(() => state.checking ? api.pause() : api.start()));
  $("at-once").addEventListener("change", () => attempt(() => api.setSetting("atOnce", Number($("at-once").value))));
  $("lock-after").addEventListener("change", () => attempt(() => api.setSetting("lockAfter", Number($("lock-after").value))));
  $("lock-sleep").addEventListener("change", () => attempt(() => api.setSetting("lockOnSleep", $("lock-sleep").checked)));

  const openDialog = dialog => {
    dialog.querySelector("form").reset();
    dialog.querySelector(".error").textContent = "";
    dialog.showModal();
  };
  for (const close of document.querySelectorAll("[data-close]")) close.addEventListener("click", () => close.closest("dialog").close());
  for (const id of ["password-dialog", "code-dialog"]) $(id).addEventListener("close", () => {
    $(id).querySelector("form").reset();
    $("fresh-code").textContent = "";
    $("fresh-code").hidden = true;
  });
  $("change-password").addEventListener("click", () => openDialog($("password-dialog")));
  $("new-code").addEventListener("click", () => openDialog($("code-dialog")));
  onSubmit($("password-dialog").querySelector("form"), async () => {
    if ($("next").value !== $("next-again").value) throw new Error("The two passwords are not the same");
    await api.changePassword($("old").value, $("next").value);
    $("password-dialog").close();
    tell("Your password was changed");
  });
  onSubmit($("code-dialog").querySelector("form"), async () => {
    $("fresh-code").textContent = await api.newCode($("code-password").value);
    $("fresh-code").hidden = false;
    $("code-password").value = "";
  });
}
