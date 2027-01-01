import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { promisify } from "node:util";
import { findProgram } from "./programs.js";
import { follow, git, gitWith, Workspace } from "./workspace.js";

const list = text => text.split("\0").filter(Boolean);

const run = promisify(execFile);
// Anything else in a copy's settings could send the sign-in or the code to another place.
const PLAIN_SETTING = /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf)|extensions\.\w+|remote\.origin\.(url|fetch|promisor|partialclonefilter)|branch\..+\.(remote|merge))$/i;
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

// The line that starts a function, class or type in the usual languages, and a plain C function.
const DEFINITION = [
  "^[[:space:]]*((export|default|declare|public|private|protected|internal|static|async|abstract|final|pub(\\([a-z]+\\))?|unsafe|override|open|sealed|data|partial|inline|virtual|suspend|const)[[:space:]]+)*(function|class|interface|enum|struct|trait|impl|def|defp|defmodule|fn|func|fun|type|module|namespace|protocol|object|record|sub)[[:space:]*(]+[A-Za-z_$]",
  "^export[[:space:]]+(default[[:space:]]+)?(const|let|var|async)[[:space:]]",
  "^[A-Za-z_][A-Za-z0-9_]*[[:space:]*]+[A-Za-z_][A-Za-z0-9_ *]*\\([^;]*$",
];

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

  /** Clears what Git and the app leave behind when the computer is switched off in the middle of something. */
  async tidy() {
    await mkdir(this.root, { recursive: true });
    const inside = (folder, wanted) => readdir(folder, { withFileTypes: true }).then(found => found.filter(wanted).map(({ name }) => join(folder, name)), () => []);
    const remove = paths => Promise.all(paths.map(path => rm(path, { recursive: true, force: true })));
    await remove(await inside(this.root, ({ name }) => /^(export|index|patch)-\w{6}$/.test(name)));
    for (const owner of await inside(this.root, entry => entry.isDirectory())) {
      for (const folder of await inside(owner, entry => entry.isDirectory())) {
        for (const place of [".git", ".git/refs/heads", ".git/refs/heads/fix"]) await remove(await inside(join(folder, place), entry => entry.isFile() && entry.name.endsWith(".lock")));
      }
    }
  }

  /** Whether the copy still holds this unfinished fix as it was left. */
  async unfinished(repo, branch, base) {
    const folder = this.folder(repo);
    try {
      await git(folder, "status", "--porcelain");
      return (await git(folder, "symbolic-ref", "HEAD")).trim() === `refs/heads/${branch}` && await this.head(repo) === base;
    } catch {
      return false;
    }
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

  /** Writes out exactly what would be offered: no ignored files, and no git history with the person's name in it. With a version, the code as it was there. */
  async export(repo, version) {
    const target = await mkdtemp(join(this.root, "export-"));
    const holder = version && await mkdtemp(join(this.root, "index-"));
    const index = holder ? { GIT_INDEX_FILE: join(holder, "index") } : {};
    try {
      if (version) await gitWith(index, this.folder(repo), "read-tree", version);
      await gitWith(index, this.folder(repo), "checkout-index", "--all", `--prefix=${target}${sep}`);
    } finally {
      if (holder) await rm(holder, { recursive: true, force: true });
    }
    // The tests run without the right to read other users' files.
    await chmod(target, 0o755);
    if (process.umask() & 0o055) {
      for (const entry of await readdir(target, { recursive: true, withFileTypes: true })) {
        if (!entry.isSymbolicLink()) await chmod(join(entry.parentPath, entry.name), entry.isDirectory() ? 0o755 : (await stat(join(entry.parentPath, entry.name))).mode | 0o444);
      }
    }
    return target;
  }

  /** Local only. Sending it sets the real author and message. */
  async keep(repo, message) {
    const folder = this.folder(repo);
    const base = (await git(folder, "rev-parse", "HEAD")).trim();
    await git(folder, "-c", "user.name=Contributions", "-c", "user.email=contributions@localhost", "-c", "commit.gpgsign=false",
      "commit", "--quiet", "--no-verify", "-m", message);
    return { base, commit: (await git(folder, "rev-parse", "HEAD")).trim() };
  }

  /** The same change with the person as its author. Trying again gives the same commit. */
  async signed(repo, { base, commit }, { name, email }, message) {
    const folder = this.folder(repo);
    const date = (await git(folder, "show", "--no-patch", "--format=%cI", commit)).trim();
    const person = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: date };
    return (await gitWith(person, folder, "commit-tree", `${commit}^{tree}`, "-p", base, "-m", message)).trim();
  }

  /** The sign-in goes in a variable, because other programs can read a command line. */
  async push(repo, target, commit, branch, token) {
    const folder = this.folder(repo);
    const settings = (await git(folder, "config", "--local", "--name-only", "--list")).split("\n").filter(Boolean);
    const strange = settings.find(name => !PLAIN_SETTING.test(name));
    if (strange) throw new Error(`This copy has an unexpected Git setting, ${strange}, so nothing was sent`);
    // GitHub's newest commits are needed to see how little has to be sent.
    await git(folder, "fetch", "--quiet", "origin");
    const secret = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader", GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` };
    await gitWith(secret, folder, "-c", "credential.helper=", "push", "--quiet", "--no-verify", `https://github.com/${target}.git`, `${commit}:refs/heads/${branch}`);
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

  /** Deletes a fix. The code goes back to what it was before, unless the copy is already used for another issue. */
  async forget(repo, branch, base) {
    const folder = this.folder(repo);
    if ((await git(folder, "symbolic-ref", "--quiet", "HEAD").catch(() => "")).trim() === `refs/heads/${branch}`) {
      await git(folder, "checkout", "--quiet", "--force", "--detach", base);
      await git(folder, "clean", "-ffdxq");
    }
    await git(folder, "branch", "--quiet", "-D", branch);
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

  /** Every ordinary file with its size in bytes. */
  async sizes(repo) {
    return list(await git(this.folder(repo), "ls-tree", "-r", "-l", "-z", "HEAD")).flatMap(line => {
      const [, size, path] = /^100\d+ blob \w+ +(\d+)\t(.+)$/s.exec(line) ?? [];
      return path ? [{ path, size: Number(size) }] : [];
    });
  }

  /** What each file defines, by path. */
  async definitions(repo) {
    const found = new Map();
    const text = await git(this.folder(repo), "grep", "-zIE", "--max-count=60", ...DEFINITION.flatMap(pattern => ["-e", pattern])).catch(() => "");
    for (const line of text.split("\n")) {
      const [path, defined] = line.split("\0");
      if (defined) found.get(path)?.push(defined) ?? found.set(path, [defined]);
    }
    return found;
  }
}
