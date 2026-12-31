import { claimOf } from "./claims.js";
import { chanceOf } from "./chances.js";
import { chat } from "./claude.js";

const MAX_MESSAGES = 200;
const MAX_TEXT = 8000;
/** Claude gets only the latest messages again, so a long chat does not cost more with each question. */
const REMEMBERED = 16;
const MAX_ISSUES = 60;
const STATUS = {
  queued: "ready to fix", solving: "a fix is being written now", waiting: "waits for its turn", fixed: "a fix is ready", stuck: "the last try gave no fix", unrated: "not rated yet",
  discuss: "needs discussion first", by_hand: "the project does not accept AI-written code", check_ai_rule: "the project's rule about AI is unclear", skipped: "set aside by the person",
};
const statusOf = issue => {
  const { status, fix } = issue, { taken, pull } = claimOf(issue), own = STATUS[status] ?? status;
  if (fix?.pull) return `pull request #${fix.pull.number} is open`;
  return taken ? `${own}, but someone else already has ${pull ? `pull request #${pull.number}, ${pull.state}` : "a pull request"} for it` : own;
};

/** What the app knows about one project, for a question about it. Nothing from another project is in it. */
export function about({ repo, issues, live, view, outside }) {
  const own = issues.filter(issue => issue.repo === repo);
  const working = own.find(issue => issue.id === live?.id);
  return {
    project: repo,
    fix_in_progress: working && {
      issue: working.number, title: working.title, text: working.body.slice(0, 4000), minutes: Math.round(live.time / 60_000), now: live.doing || undefined,
      steps: live.entries.slice(-40).map(({ kind, text }) => `${kind}: ${text}`), last_output: live.output.slice(-3000) || undefined,
    },
    fixes: own.filter(({ fix }) => fix).map(({ number, title, fix }) => ({
      issue: number, title, cause: fix.cause, summary: fix.summary, problem: fix.problem, files: fix.files, description: fix.text, approved: fix.approved, pull_request: fix.pull?.number,
    })).slice(0, 5),
    issues: own.slice(0, MAX_ISSUES).map(issue => ({ number: issue.number, title: issue.title, status: statusOf(issue), ease: issue.ease, reason: issue.reason, chance_of_merge: issue.status === "queued" && !claimOf(issue).taken ? chanceOf(issue, outside)?.level : undefined })),
    outside_pull_requests: outside,
    issues_left_out: Math.max(0, own.length - MAX_ISSUES) || undefined,
    open_file: view,
  };
}

/** The issues that a question names by number, with their full text. */
export const named = (question, repo, issues) => {
  const numbers = new Set([...question.matchAll(/(?:#|\bissue\s+)(\d+)/gi)].map(([, number]) => Number(number)));
  return issues.filter(issue => issue.repo === repo && numbers.has(issue.number)).slice(0, 3).map(({ number, title, body }) => ({ number, title, text: body.slice(0, 8000) }));
};

/** One conversation with Claude for each project. Several can be answered at the same time. */
export class Chats {
  #asking = new Map();

  /** show tells the window what changed, and facts and folder say what Claude may know and read. */
  constructor({ store, show, facts, folder, ask = chat }) {
    Object.assign(this, { store, show, facts, folder, ask });
  }

  state(repo) {
    const now = this.#asking.get(repo);
    return { repo, messages: this.store.chats[repo] ?? [], busy: Boolean(now), doing: now?.doing ?? "" };
  }

  #add(repo, from, text) {
    this.store.setChat(repo, [...this.store.chats[repo] ?? [], { from, text, at: Date.now() }].slice(-MAX_MESSAGES));
  }

  send(repo, words, view) {
    const question = typeof words === "string" ? words.trim() : "";
    if (!question) throw new Error("Write a question first");
    if (question.length > MAX_TEXT) throw new Error(`Keep a question under ${MAX_TEXT} characters`);
    if (this.#asking.has(repo)) throw new Error("Claude is still answering the last question");
    const now = { control: new AbortController(), doing: "Getting the project" };
    const earlier = (this.store.chats[repo] ?? []).filter(({ from }) => from !== "app").slice(-REMEMBERED).map(({ from, text }) => ({ from, text }));
    this.#asking.set(repo, now);
    this.#add(repo, "person", question);
    this.show(repo);
    now.done = this.#answer(repo, now, { question, earlier, view }).finally(() => {
      this.#asking.delete(repo);
      this.show(repo);
    });
  }

  async #answer(repo, now, { question, earlier, view }) {
    const { signal } = now.control;
    try {
      const folder = await this.folder(repo);
      signal.throwIfAborted();
      this.#tell(repo, now, "Thinking");
      const answer = await this.ask({ question, earlier, facts: this.facts(repo, view, question), folder }, {
        repo, signal, tell: doing => this.#tell(repo, now, doing),
      });
      signal.throwIfAborted();
      this.#add(repo, "claude", answer);
    } catch (error) {
      if (!now.gone) this.#add(repo, "app", signal.aborted ? "You stopped this answer." : error.message);
    }
  }

  #tell(repo, now, doing) {
    if (now.doing === doing) return;
    now.doing = doing;
    this.show(repo);
  }

  stop(repo) {
    this.#asking.get(repo)?.control.abort();
  }

  clear(repo) {
    if (this.#asking.has(repo)) throw new Error("Stop the answer first");
    this.store.setChat(repo, []);
    this.show(repo);
  }

  /** For a project that was removed, or an app that closes: ends without another message. */
  async end(repo) {
    const ending = [...this.#asking].filter(([name]) => !repo || name === repo).map(([, now]) => now);
    for (const now of ending) {
      now.gone = true;
      now.control.abort();
    }
    await Promise.allSettled(ending.map(({ done }) => done));
  }
}
