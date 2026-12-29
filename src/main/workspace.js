import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { isRepo } from "./github.js";
import { findProgram } from "./programs.js";

const run = promisify(execFile);
const MAX_FILE = 2_000_000;

// No hooks: the person's own global hooks are not meant for these copies.
export async function git(cwd, ...args) {
  const { stdout } = await run(findProgram("git"), ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd, maxBuffer: 50_000_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return stdout;
}

export class Workspace {
  #opening = new Map();

  constructor(root, address = repo => `https://github.com/${repo}.git`) {
    this.root = root;
    this.address = address;
  }

  folder(repo) {
    if (!isRepo(repo)) throw new Error("That is not a repo name");
    return join(this.root, ...repo.split("/"));
  }

  open(repo) {
    if (!this.#opening.has(repo)) {
      this.#opening.set(repo, this.#download(repo).finally(() => this.#opening.delete(repo)));
    }
    return this.#opening.get(repo);
  }

  async #download(repo) {
    const folder = this.folder(repo);
    if (existsSync(folder)) return folder;
    const partial = `${folder}~partial`;
    await mkdir(dirname(folder), { recursive: true });
    await rm(partial, { recursive: true, force: true });
    try {
      await git(this.root, "clone", "--quiet", "--filter=blob:none", "--no-recurse-submodules", "--", this.address(repo), partial);
      await rename(partial, folder);
    } catch (error) {
      await rm(partial, { recursive: true, force: true });
      const reason = error.code === "ENOENT" ? "Git is not installed" : String(error.stderr ?? "").trim().split("\n").at(-1).slice(0, 200);
      throw new Error(`${repo} could not be downloaded. ${reason}`.trim());
    }
    return folder;
  }

  async files(repo) {
    const folder = this.folder(repo);
    const names = text => text.split("\0").filter(Boolean);
    const [all, edited, added] = await Promise.all([
      git(folder, "ls-files", "-z", "--cached", "--others", "--exclude-standard"),
      git(folder, "diff", "-z", "--name-only", "HEAD"),
      git(folder, "ls-files", "-z", "--others", "--exclude-standard"),
    ]);
    return { all: names(all).slice(0, 50_000), changed: [...names(edited), ...names(added)] };
  }

  async #locate(repo, path) {
    const folder = await realpath(this.folder(repo));
    const file = await realpath(join(folder, path));
    const inside = relative(folder, file);
    const parts = inside.split(sep);
    if (!inside || isAbsolute(path) || isAbsolute(inside) || parts[0] === ".." || parts.some(part => part.toLowerCase() === ".git")) {
      throw new Error("That file is outside the project");
    }
    const info = await stat(file);
    if (!info.isFile()) throw new Error("That is not a file");
    if (info.size > MAX_FILE) throw new Error("That file is too large to open here");
    return { folder, file, name: parts.join("/") };
  }

  async read(repo, path) {
    const { folder, file, name } = await this.#locate(repo, path);
    const data = await readFile(file);
    let text;
    try {
      if (data.includes(0)) throw new Error();
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
    } catch {
      throw new Error("That is not a text file");
    }
    const original = await git(folder, "show", `HEAD:${name}`).catch(() => "");
    return { text, original };
  }

  async save(repo, path, text, previous) {
    if (typeof text !== "string" || text.length > MAX_FILE) throw new Error("That file is too large to save here");
    const { file } = await this.#locate(repo, path);
    if (await readFile(file, "utf8") !== previous) throw new Error("This file changed outside the editor");
    await writeFile(file, text);
  }
}
