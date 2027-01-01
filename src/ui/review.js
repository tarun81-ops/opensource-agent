import { pastView } from "./live.js";
import { $, api, attempt, button, coded, copy, make, redraw, tile } from "./dom.js";
import { claimBox } from "./claim.js";
import { cheer } from "./motion.js";

let commit = null, parts = null;
const rejected = new Set(), decided = new Set();

function lines(part) {
  if (!part.lines.length) return make("p", { className: "quiet pad" }, "There is no text to show. The file is not text, is empty, or only its settings changed.");
  const kind = { "+": "added", "-": "removed" };
  return make("div", { className: "lines", tabIndex: 0, attributes: { role: "region", "aria-label": `Changes in ${part.path}` } }, ...part.lines.map(({ sign, before, after, text }) =>
    make("div", { className: kind[sign] ?? "" }, make("span", { className: "number", attributes: { "aria-hidden": "true" } }, String(after ?? before ?? "")), make("span", { className: "sign" }, sign), make("code", {}, text))));
}

function partBox(part, redo) {
  const out = rejected.has(part.id), done = decided.has(part.id);
  const choose = reject => () => {
    decided.add(part.id);
    reject ? rejected.add(part.id) : rejected.delete(part.id);
    redo();
  };
  const undo = () => { decided.delete(part.id); rejected.delete(part.id); redo(); };
  const about = { attributes: { "aria-label": `Undo, ${part.path}` } };
  return make("article", { className: out ? "part out" : "part" },
    make("header", {}, make("span", { className: "path" }, part.path),
      ...(done ? [make("span", { className: `tag ${out ? "bad" : "good"}` }, out ? "Rejected" : "Kept"), button("Undo", undo, "plain", { key: `a${part.id}`, ...about })]
        : [button("Keep", choose(false), "outline", { key: `a${part.id}` }), button("Reject", choose(true), "plain", { key: `b${part.id}` })])),
    lines(part));
}

const fact = (title, text) => make("li", {}, make("strong", {}, title), make("span", { className: "quiet" }, text));

export function drawReview(issue, fresh, { go, openProject, keptOpen, redoBox, deleteFix }) {
  const { id, repo, fix, gone } = issue;
  if (commit !== fix.commit || fresh) {
    if (commit !== fix.commit) { rejected.clear(); decided.clear(); parts = null; }
    commit = fix.commit;
    attempt(async () => {
      const loaded = await api.fixParts(id);
      if (commit !== fix.commit) return;
      parts = loaded;
      if (!$("review").hidden) redo();
    });
  }
  const redo = () => drawReview(issue, false, { go, openProject, keptOpen, redoBox, deleteFix });
  const keep = parts?.filter(part => !rejected.has(part.id)).map(part => part.id) ?? [];
  const aside = button("Set aside", () => attempt(() => api.setSkipped(id, true)), "plain", { title: "Frees this project for its next fix. You can bring it back later." });
  const remove = button("Delete fix", () => deleteFix(issue), "plain", { title: "Deletes this fix and frees the project for another issue." });
  const actions = fix.pull ? [button(`View pull request #${fix.pull.number}`, () => attempt(() => api.viewPull(repo, fix.pull.number)), "primary"), button("Open project", () => openProject(repo))]
    : fix.approved ? [button("Write the pull request", () => go("send", id), "primary"), button("Open project", () => openProject(repo)), aside, remove]
    : [
      button(rejected.size ? "Test the parts I kept" : "Approve fix", () => attempt(async () => {
        const whole = !rejected.size;
        await api.keepParts(id, keep);
        if (whole) cheer($("review").querySelector(".primary"));
      }), "primary", { key: "approve", disabled: !keep.length }),
      button("Open project", () => openProject(repo)),
      aside,
      remove,
    ];
  redraw($("review"),
    button("Back to home", () => go("home"), "back"),
    make("header", {}, make("div", {}, make("h1", { tabIndex: -1 }, ...coded(issue.title)), make("p", { className: "lead" }, tile(repo, "small"), `${repo} #${issue.number}`))),
    gone && !fix.pull && make("p", { className: "notice" }, "This issue has since been closed or taken by someone else."),
    !fix.rules && !fix.pull && make("p", { className: "notice" }, "This fix was written before the app followed the project’s own rules. You can have it written again below."),
    fix.note && make("p", { className: "notice", attributes: { role: "alert" } }, fix.note),
    !fix.pull && claimBox(issue, redo),
    make("p", { className: "say" }, fix.summary),
    fix.rejected && make("p", { className: "quiet" }, `You left out ${fix.rejected === 1 ? "1 part" : `${fix.rejected} parts`} of the first version, so this summary may mention more than is here.`),
    ...(parts ? parts.map(part => fix.approved ? make("article", { className: "part" }, make("header", {}, make("span", { className: "path" }, part.path)), lines(part)) : partBox(part, redo)) : [make("p", { className: "quiet" }, "Loading the changes")]),
    fix.text && make("h2", {}, "Pull request description"),
    fix.text && make("div", { className: "sheet pad" }, make("strong", {}, fix.title), make("p", { className: "report" }, fix.text),
      button("Copy description", event => attempt(() => copy(event.currentTarget, `${fix.title}\n\n${fix.text}`)), "outline", { key: "copy" })),
    fix.notes && make("h2", {}, "Notes for you"),
    fix.notes && make("div", { className: "sheet pad" }, make("p", { className: "report" }, fix.notes), make("p", { className: "quiet" }, "Only you see these. Use them to understand the change and to answer the maintainers.")),
    make("ul", { className: "facts" }, fact("Tests passed", "The project’s own tests, with no internet"), fact("Second check passed", fix.by ? `${fix.by} read the change again, without its own notes` : "Another model read the change"), fix.rules?.length > 0 && fact("Project rules read", new Intl.ListFormat("en").format(fix.rules)), fact("AI use is stated", "It is in the pull request text")),
    fix.trail && keptOpen(`trail ${id}`, "How it went", ...pastView(fix.trail)),
    make("div", { className: "actions" }, ...actions),
    make("p", { className: "quiet" }, fix.pull ? "The pull request is open. Replies from the maintainers show on the Pull requests page." : fix.approved ? "The fix is kept on this computer. You can read and change the text before anything is sent to GitHub."
      : rejected.size ? "The tests and the final check run again with only the parts you keep." : "Approving keeps the fix on this computer. Nothing is posted to GitHub."),
    ...(fix.pull ? [] : redoBox(issue)));
}
