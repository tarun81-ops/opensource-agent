import { Dial } from "./dial.js";
import { icon, make } from "./dom.js";
import { enter } from "./motion.js";

export const STAGES = ["Get ready", "Write the fix", "Run the tests", "Final check"];
const KINDS = { step: ["dot", ""], note: ["note", "Claude:"], read: ["file", "Read"], search: ["search", "Searched for"], edit: ["edit", "Changed"] };
const number = new Intl.NumberFormat("en");

export function clock(time) {
  const seconds = Math.max(0, Math.floor(time / 1000)), hours = Math.floor(seconds / 3600);
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60].map(part => String(part).padStart(2, "0"));
  return hours ? `${hours}:${parts.join(":")}` : `${Number(parts[0])}:${parts[1]}`;
}

const filesOf = (entries, kind) => new Set(entries.filter(entry => entry.kind === kind).map(entry => entry.text));

const line = ({ at, stage, kind, text }) => {
  const [image, verb] = KINDS[kind];
  return make("li", { className: `${kind} s${stage ?? 0}` }, icon(image), make("p", {}, verb && make("span", { className: "quiet" }, `${verb} `), ["read", "search", "edit"].includes(kind) ? make("code", {}, text) : text),
    make("time", { className: "quiet" }, clock(at)));
};

function numbers({ entries, tokens, cost }) {
  const value = (name, text, title = "") => make("div", { title }, make("dt", {}, name), make("dd", {}, text));
  return [
    value("Files read", number.format(filesOf(entries, "read").size)),
    value("Files changed", number.format(filesOf(entries, "edit").size)),
    value("Tokens", number.format(tokens), "New text that Claude read or wrote. What it had already read before is not counted again."),
    value("API price", cost ? `$${cost.toFixed(2)}` : "\u2013", "What this would cost through the API. With your own Claude login, your plan covers it."),
  ];
}

/** One fix while it is being written. The page stays the same and only new lines are added, so reading and scrolling are not disturbed. */
class Live {
  constructor(id) {
    this.id = id;
    this.count = 0;
    this.time = make("strong", { className: "clock" });
    this.stage = make("span", { className: "quiet" });
    this.dial = new Dial(this.time, this.stage);
    this.now = make("p", { className: "now", attributes: { role: "status" } });
    this.sign = make("p", { className: "sign quiet" });
    this.stages = make("ol", { className: "steps", attributes: { "aria-label": "Stages" } }, ...STAGES.map((name, index) => make("li", { className: `s${index}` }, make("span", {}, name), make("small", {}))));
    this.feed = make("ol", { className: "feed", tabIndex: 0, attributes: { "aria-label": "What has happened" } });
    this.values = make("dl", { className: "numbers" });
    this.output = make("pre", { tabIndex: 0, attributes: { "aria-label": "Test output" } });
    this.screen = make("section", { className: "output" }, make("h2", {}, "Output"), this.output);
    this.element = make("div", { className: "live" },
      make("div", { className: "top" }, this.dial.element, make("div", { className: "telling" }, this.now, this.sign, this.stages)),
      make("div", { className: "columns" }, make("section", {}, make("h2", {}, "Activity"), this.feed), make("aside", {}, make("h2", {}, "So far"), this.values)),
      this.screen);
    this.timer = setInterval(() => this.tick(), 1000);
  }

  tick() {
    if (!this.element.isConnected) return;
    const time = this.base + performance.now() - this.received;
    this.time.textContent = clock(time);
    this.stage.textContent = STAGES[this.live.stage] ?? "";
    this.dial.set({ stage: this.live.stage, seconds: time / 1000 });
    const quiet = this.live.quiet + performance.now() - this.received, since = time - (this.step?.at ?? 0);
    this.sign.textContent = [this.live.doing, `${clock(since)} on this step`, quiet > 10_000 && `nothing new for ${clock(quiet)}, still running`].filter(Boolean).join(", ");
    this.live.stages.forEach((stage, index) => {
      this.stages.children[index].lastChild.textContent = stage ? clock(stage.spent + (stage.since === undefined ? 0 : time - stage.since)) : "";
    });
  }

  update(live) {
    const { feed, output } = this;
    Object.assign(this, { live, base: live.time, received: performance.now() });
    const last = live.entries.findLast(entry => entry.kind === "step");
    this.step = last;
    if (last && this.now.textContent !== last.text) this.now.textContent = last.text;
    [...this.stages.children].forEach((item, index) => { item.className = `s${index} ${index < live.stage ? "done" : index === live.stage ? "now" : ""}`; });
    if (this.last !== live.stage && this.element.isConnected) this.dial.wave();
    this.last = live.stage;
    const key = entry => entry && `${entry.at} ${entry.kind} ${entry.text}`;
    const known = live.entries.findIndex(entry => key(entry) === this.latest);
    const follow = !feed.isConnected || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
    if (known < 0) feed.replaceChildren();
    const fresh = live.entries.slice(known + 1).map(line);
    feed.append(...fresh);
    if (known >= 0) enter(fresh);
    this.latest = key(live.entries.at(-1));
    if (follow) feed.scrollTop = feed.scrollHeight;
    this.values.replaceChildren(...numbers(live));
    if (output.textContent !== live.output) {
      const down = output.scrollHeight - output.scrollTop - output.clientHeight < 40;
      output.textContent = live.output;
      if (down) output.scrollTop = output.scrollHeight;
    }
    this.screen.hidden = !live.output;
    this.tick();
  }

  end() {
    clearInterval(this.timer);
  }
}

let shown;

export function liveView(live) {
  if (shown?.id !== live.id || shown.live && shown.live.time > live.time) {
    shown?.end();
    const made = shown = new Live(live.id);
    queueMicrotask(() => made.tick());
  }
  shown.update(live);
  return shown.element;
}

export const updateLive = live => { if (shown?.id === live.id && shown.element.isConnected) shown.update(live); };

/** After a scroll position was lost by moving the view to a redrawn page. */
export function keepPlace(draw) {
  const places = shown ? [shown.feed, shown.output].map(area => [area, area.scrollTop]) : [];
  draw();
  for (const [area, top] of places) area.scrollTop = top;
}

export const pastView = trail => [
  make("dl", { className: "numbers" }, make("div", {}, make("dt", {}, "Time"), make("dd", {}, clock(trail.time))), ...numbers(trail)),
  make("ol", { className: "feed", tabIndex: 0, attributes: { "aria-label": "What happened" } }, ...trail.entries.map(line)),
];
