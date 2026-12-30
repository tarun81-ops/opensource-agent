import { relative, sep } from "node:path";
import { cost } from "./openrouter.js";

const MAX_ENTRIES = 300;
const MAX_OUTPUT = 12_000;
const TOOLS = { Read: "read", Grep: "search", Glob: "search", Edit: "edit", Write: "edit" };

/** Programs colour their output and redraw lines in a terminal. Only the last state of each line is kept. */
export const plain = text => text.replace(/\x1b(\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)|[()][A-Z0-9])/g, "").replace(/\r+\n/g, "\n").replace(/[^\n]*\r(?=[^\n])/g, "");

/** Turns one line of Claude Code's output into what a person wants to know about it. */
export function readEvent(event, folder) {
  if (event?.type !== "assistant" || !Array.isArray(event.message?.content)) return [];
  const local = path => {
    const short = folder ? relative(folder, String(path)) : String(path);
    return (short.startsWith("..") ? String(path) : short).split(sep).join("/");
  };
  return event.message.content.flatMap(({ type, text, name, input = {} }) => {
    if (type === "text" && text?.trim()) return [{ kind: "note", text: text.trim().slice(0, 400) }];
    if (type !== "tool_use" || !TOOLS[name]) return [];
    return [{ kind: TOOLS[name], text: TOOLS[name] === "search" ? String(input.pattern ?? "").slice(0, 200) : local(input.file_path ?? "").slice(0, 300) }];
  });
}

const DOING = { thinking: "Claude is thinking", text: "Claude is writing", tool_use: "Claude is choosing its next step" };
const doing = event => event?.type === "stream_event" ? DOING[event.event?.content_block?.type] : undefined;

/** Claude Code repeats a message's usage once for each piece of it, so only the last count for each message is kept. */
export class Spending {
  #messages = new Map();

  constructor(prices) {
    this.prices = prices;
  }

  #done = { tokens: 0, cost: 0 };

  add(event) {
    const { usage } = event ?? {};
    if (event?.type === "assistant") this.#messages.set(event.message.id, tokens(event.message.usage));
    else if (usage) {
      this.#done.tokens += tokens(usage);
      this.#done.cost += this.prices ? cost(usage, this.prices) : Number(event.total_cost_usd) || 0;
      this.#messages.clear();
    }
  }

  get total() {
    return { tokens: this.#done.tokens + [...this.#messages.values()].reduce((sum, count) => sum + count, 0), cost: this.#done.cost };
  }
}
const tokens = (usage = {}) => (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.output_tokens || 0);

/** Follows one fix from start to end: what happens, when, and what it costs. */
export class Trail {
  #entries = [];
  #stages = [];
  #output = "";
  #old = false;
  #doing = "";
  #heard;
  #spending;
  #timer;

  constructor(id, show, now = Date.now, prices) {
    Object.assign(this, { id, show, now, started: now() });
    this.#spending = new Spending(prices);
  }

  #changed() {
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      this.show();
    }, 200);
  }

  #add(kind, text) {
    const last = this.#entries.at(-1);
    if (last?.kind === kind && last.text === text) return;
    this.#entries.push({ at: this.now() - this.started, stage: this.stage ?? 0, kind, text });
    if (this.#entries.length > MAX_ENTRIES) this.#entries.splice(1, 1);
    this.#changed();
  }

  step(stage, text) {
    const at = this.now() - this.started;
    if (stage !== this.stage) {
      this.#stop(at);
      this.#stages[stage] ??= { spent: 0 };
      this.#stages[stage].since = at;
      this.stage = stage;
    }
    this.#old = true;
    this.#doing = "";
    this.#heard = this.now();
    this.#add("step", text);
  }

  #stop(at) {
    const last = this.#stages[this.stage];
    if (last?.since === undefined) return;
    last.spent += at - last.since;
    delete last.since;
  }

  claude(event, folder) {
    this.#heard = this.now();
    this.#doing = event?.type === "result" ? "" : doing(event) ?? this.#doing;
    this.#spending.add(event);
    for (const { kind, text } of readEvent(event, folder)) this.#add(kind, text);
    this.#changed();
  }

  /** What a step printed stays until the next one prints something, so a short run can still be read. */
  print(text) {
    this.#heard = this.now();
    if (this.#old) this.#output = "";
    this.#old = false;
    this.#output = (this.#output + text).slice(-MAX_OUTPUT);
    this.#changed();
  }

  snapshot() {
    return {
      id: this.id, time: this.now() - this.started, stage: this.stage, stages: Array.from(this.#stages, stage => ({ ...stage })),
      entries: [...this.#entries], doing: this.#doing, quiet: this.now() - (this.#heard ?? this.started), output: plain(this.#output), ...this.#spending.total,
    };
  }

  /** What is kept with the fix, so that the person can read later how it went. */
  end() {
    clearTimeout(this.#timer);
    this.#stop(this.now() - this.started);
    const { output, id, stage, doing, quiet, ...kept } = this.snapshot();
    return kept;
  }
}
