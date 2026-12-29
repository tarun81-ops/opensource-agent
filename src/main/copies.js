import { mkdtemp } from "node:fs/promises";
import { join, sep } from "node:path";
import { git, Workspace } from "./workspace.js";

const list = text => text.split("\0").filter(Boolean);

/** The Solver's own clones, kept apart from the ones the person edits. Each fix is a branch. */
export class Copies extends Workspace {
  async start(repo, branch) {
    const folder = await this.open(repo);
    await git(folder, "fetch", "--quiet", "--prune", "origin");
    await git(folder, "remote", "set-head", "origin", "--auto");
    await git(folder, "checkout", "--quiet", "--force", "-B", branch, "origin/HEAD");
    await git(folder, "clean", "-ffdxq");
    return folder;
  }

  async change(repo) {
    const folder = this.folder(repo);
    await git(folder, "add", "-A");
    const diff = (...options) => git(folder, "diff", "--cached", "--no-ext-diff", "--no-textconv", "--no-color", ...options);
    return {
      diff: await diff(),
      files: list(await diff("--name-only", "--no-renames", "-z")),
      removed: list(await diff("--name-only", "--no-renames", "--diff-filter=D", "-z")),
    };
  }

  /** Writes out exactly what would be offered: no ignored files, and no git history with the person's name in it. */
  async export(repo) {
    const target = await mkdtemp(join(this.root, "export-"));
    await git(this.folder(repo), "checkout-index", "--all", `--prefix=${target}${sep}`);
    return target;
  }

  /** Local only. The pull request step will set the real author and message. */
  async keep(repo, message) {
    const folder = this.folder(repo);
    const base = (await git(folder, "rev-parse", "HEAD")).trim();
    await git(folder, "-c", "user.name=Contributions", "-c", "user.email=contributions@localhost", "-c", "commit.gpgsign=false",
      "commit", "--quiet", "--no-verify", "-m", message);
    return { base, commit: (await git(folder, "rev-parse", "HEAD")).trim() };
  }

  async version(repo, { base, commit }, path) {
    const show = revision => git(this.folder(repo), "show", `${revision}:${path}`).catch(() => "");
    const [text, original] = await Promise.all([show(commit), show(base)]);
    return { text, original };
  }

  search(repo, words) {
    if (!words.length) return "";
    return git(this.folder(repo), "grep", "-nIF", "--max-count=3", ...words.flatMap(word => ["-e", word])).catch(() => "");
  }
}
