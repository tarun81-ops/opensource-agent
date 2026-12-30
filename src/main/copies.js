import { execFile } from "node:child_process";
import { chmod, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { promisify } from "node:util";
import { findProgram } from "./programs.js";
import { follow, git, Workspace } from "./workspace.js";

const list = text => text.split("\0").filter(Boolean);

const run = promisify(execFile);
const decode = text => Buffer.from(text, "latin1").toString();

function readPart(raw) {
  const [, before, after] = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(raw) ?? [];
  if (!before) return [];
  let old = Number(before), now = Number(after);
  return decode(raw).split("\n").slice(1, -1).map(line => {
    const sign = line[0], text = line.slice(1);
    if (sign === "-") return { sign, before: old++, text };
    if (sign === "+") return { sign, after: now++, text };
    return sign === " " ? { sign, before: old++, after: now++, text } : { sign, text: text.trim() };
  });
}

/** The Solver's own clones, kept apart from the ones the person edits. Each fix is a branch. */
export class Copies extends Workspace {
  async start(repo, branch, signal, print) {
    const folder = await this.open(repo, print);
    // Git for Windows changes line endings, which breaks scripts and tests in a Linux container.
    if ((await git(folder, "config", "--local", "--get", "core.autocrlf").catch(() => "")).trim() !== "false") {
      await git(folder, "config", "core.autocrlf", "false");
      await git(folder, "rm", "-r", "--quiet", "--cached", "--ignore-unmatch", "--", ".");
      await git(folder, "reset", "--quiet", "--hard");
    }
    await follow(folder, ["fetch", "--progress", "--prune", "origin"], { signal, print });
    await git(folder, "remote", "set-head", "origin", "--auto");
    await this.goTo(repo, branch, "origin/HEAD");
    return folder;
  }

  async head(repo) {
    return (await git(this.folder(repo), "rev-parse", "HEAD")).trim();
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
    // The tests run without the right to read other users' files.
    await chmod(target, 0o755);
    if (process.umask() & 0o055) {
      for (const entry of await readdir(target, { recursive: true, withFileTypes: true })) {
        if (!entry.isSymbolicLink()) await chmod(join(entry.parentPath, entry.name), entry.isDirectory() ? 0o755 : (await stat(join(entry.parentPath, entry.name))).mode | 0o444);
      }
    }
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

  /** The fix as git sees it: for each file its heading and its separate changes, byte for byte. */
  async #patch(repo, { base, commit }) {
    const folder = this.folder(repo);
    const options = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", base, commit];
    const { stdout } = await run(findProgram("git"), [...options, "--binary", "-U3"], { cwd: folder, encoding: "latin1", maxBuffer: 50_000_000, windowsHide: true });
    const paths = list(await git(folder, ...options, "--name-only", "-z"));
    return stdout.split(/^(?=diff --git )/m).filter(Boolean).flatMap((file, index) => {
      const [heading, ...changes] = file.split(/^(?=@@ -)/m);
      return (changes.length ? changes : [""]).map(raw => ({ path: paths[index], heading, raw }));
    });
  }

  async parts(repo, fix) {
    return (await this.#patch(repo, fix)).map(({ path, raw }, id) => ({ id, path, lines: readPart(raw) }));
  }

  async goTo(repo, branch, revision) {
    await git(this.folder(repo), "checkout", "--quiet", "--force", "-B", branch, revision);
    await git(this.folder(repo), "clean", "-ffdxq");
  }

  async applyParts(repo, fix, keep) {
    const chosen = (await this.#patch(repo, fix)).filter((_, id) => keep.includes(id));
    const patch = chosen.map(({ heading, raw }, index) => (chosen[index - 1]?.heading === heading ? "" : heading) + raw).join("");
    const holder = await mkdtemp(join(this.root, "patch-"));
    try {
      await writeFile(join(holder, "patch"), patch, "latin1");
      await git(this.folder(repo), "apply", "--index", "--whitespace=nowarn", join(holder, "patch"));
    } finally {
      await rm(holder, { recursive: true, force: true });
    }
  }

  async tracked(repo) {
    return list(await git(this.folder(repo), "ls-files", "-z"));
  }

  places(repo, words) {
    if (!words.length) return "";
    return git(this.folder(repo), "grep", "-nIF", "--max-count=3", ...words.flatMap(word => ["-e", word])).catch(() => "");
  }
}
