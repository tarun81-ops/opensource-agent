import { arrive, countUp } from "./motion.js";
import { $, api, attempt, button, make, redraw, row, sheet } from "./dom.js";

const number = new Intl.NumberFormat("en"), short = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const money = value => `$${value.toFixed(value && value < .01 ? 3 : 2)}`;
let all = false, asked = 0;

export const stats = (...values) => make("dl", { className: "stats" }, ...values.map(([value, name, count]) =>
  make("div", {}, make("dt", {}, name), make("dd", { ...count !== undefined && { attributes: { "data-count": String(count) } } }, String(value)))));

function amounts({ tokens, cost, steps, limit }) {
  const part = limit ? Math.min(100, Math.round(steps / limit * 100)) : 0;
  return [
    limit ? make("div", { className: "used" },
      make("div", { className: "meter", attributes: { "aria-hidden": "true" } }, make("i", { style: `width: ${part}%` })),
      make("span", { className: "quiet" }, steps ? `${steps} of ${limit} steps allowed` : `Up to ${limit} steps allowed`)) : null,
    make("div", { className: "price" }, make("strong", {}, `${short.format(tokens)} tokens`), make("span", { className: "quiet" }, `about ${money(cost)}`)),
  ].filter(Boolean);
}
const RESULTS = { fixed: "Fixed", stuck: "No fix", stopped: "Stopped" };

function show({ rows, tokens, cost, fixes, billed }) {
  $("usage-lead").textContent = all ? "What each fix has used since you started." : "What each fix used this month.";
  redraw($("usage-body"),
    make("div", { className: "choices", attributes: { role: "group", "aria-label": "Time" } }, ...[["This month", false], ["All time", true]].map(([name, value]) =>
      button(name, () => { all = value; drawUsage(); }, "", { attributes: { "aria-pressed": String(value === all) } }))),
    stats([fixes, fixes === 1 ? "fix" : "fixes", fixes], [short.format(tokens), "tokens"], [money(cost), "at API prices"]),
    rows.length ? sheet(...rows.map(run => row({
      title: run.kind === "chat" ? "Chat with Claude" : run.id ? run.title : "Rating issues", detail: run.kind === "chat" ? `${run.repo}. ${number.format(run.runs)} ${run.runs === 1 ? "question" : "questions"}` : run.id ? `${run.repo} #${run.number}. ${RESULTS[run.result] ?? ""}.` : `${number.format(run.runs)} ${run.runs === 1 ? "check" : "checks"} for new issues`, key: run.id || "rate",
    }, ...amounts(run)))) : make("p", { className: "quiet empty" }, "Nothing yet. What Claude uses is counted from the first check for new issues."),
    make("p", { className: "quiet note" }, [
      billed > 0 && `About ${money(billed)} of this was paid with your OpenRouter credits.`,
      cost > billed && "Work done with your Claude login is covered by your plan, so you are not billed for it. The amounts show what it would cost at API prices.",
      "A fix stops when it reaches its limit.",
    ].filter(Boolean).join(" ")));
}

export function drawUsage() {
  const turn = ++asked;
  attempt(async () => {
    const found = await api.usage(all);
    if (turn !== asked) return;
    show(found);
    arrive($("usage-body"));
    countUp($("usage-body").querySelectorAll("[data-count]"));
  });
}
