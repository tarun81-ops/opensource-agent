import { make, tag } from "./dom.js";

const LEVELS = { good: ["Good chance", "good"], fair: ["Fair chance", "warm"], low: ["Low chance"] };
const TITLES = { good: "Good chance to be merged", fair: "Fair chance to be merged", low: "Low chance to be merged" };

export const canStart = issue => issue.status === "queued" && !issue.claim.taken && !issue.gone;
export const bestFirst = issues => issues.filter(issue => canStart(issue) && issue.chance).toSorted((a, b) => b.chance.score - a.chance.score);
export const chanceTag = ({ chance }) => tag(...LEVELS[chance.level]);
/** The strongest reason in one sentence, for a list. A list of one project says once what holds for the whole project. */
export const chanceLine = ({ chance: { level, good, bad, record } }, alone) => level === "low" && !alone ? record.text : good[0] ?? bad[0] ?? (alone ? "Nothing special speaks for or against it" : record.text);

export function chanceBox(issue) {
  const { level, good, bad, record } = issue.chance;
  const reasons = (list, className) => list.map(text => make("li", { className }, text));
  return make("div", { className: "chance" },
    make("strong", {}, TITLES[level]),
    make("ul", {}, ...reasons(good, "for"), ...reasons(bad, "against"), make("li", { className: record.good ? "for" : "against" }, record.text)),
    make("p", { className: "quiet" }, "This is an estimate. The maintainers decide."));
}
