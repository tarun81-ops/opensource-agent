import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { isRepo } from "./github.js";
import { findProgram } from "./programs.js";

const run = promisify(execFile);
const MAX_FILE = 2_000_000;
const MAX_MATCHES = 500;
const MAX_FOLDERS = 1000;
const isGit = name => /^(\.git|git~\d+)$/i.test(name);
// These cannot be used on Windows, and a project is shared with people who use it.
const badName = name => !name || name.length > 200 || /[<>:"|?*\\\u0000-\u001f]|[. ]$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name);
const inside = (parent, path) => {
  const way = relative(parent, path);
  return !isAbsolute(way) && way.split(sep)[0] !== "..";
};

// No hooks: the person's own global hooks are not meant for these copies.
export const git = (cwd, ...args) => gitWith({}, cwd, ...args);

export async function gitWith(variables, cwd, ...args) {
  const { stdout } = await run(findProgram("git"), ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd, maxBuffer: 50_000_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...variables },
  });
  return stdout;
}

/** For slow git work: tells what git reports, and stops when almost nothing arrives for a minute. */
export function follow(cwd, args, { signal, print } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(findProgram("git"), ["-c", "core.hooksPath=/dev/null", "-c", "http.lowSpeedLimit=1000", "-c", "http.lowSpeedTime=60", ...args], {
      cwd, signal, windowsHide: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", text => {
      stderr = (stderr + text).slice(-20_000);
      print?.(text);
    });
    child.on("error", reject).on("close", code => code === 0 ? resolve() : reject(Object.assign(new Error("Git stopped"), { stderr })));
  });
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

  open(repo, print) {
    if (!this.#opening.has(repo)) {
      this.#opening.set(repo, this.#download(repo, print).finally(() => this.#opening.delete(repo)));
    }
    return this.#opening.get(repo);
  }

  async #download(repo, print) {
    const folder = this.folder(repo);
    if (existsSync(folder)) return folder;
    const partial = `${folder}~partial`;
    await mkdir(dirname(folder), { recursive: true });
    await rm(partial, { recursive: true, force: true });
    try {
      await follow(this.root, ["clone", "--progress", "--filter=blob:none", "--no-recurse-submodules", "--", this.address(repo), partial], { print });
      await rename(partial, folder);
    } catch (error) {
      await rm(partial, { recursive: true, force: true });
      const reason = error.code === "ENOENT" ? "Git is not installed" : String(error.stderr ?? "").trim().split(/[\r\n]/).at(-1).slice(0, 200);
      throw new Error(`${repo} could not be downloaded. ${reason}`.trim());
    }
    return folder;
  }

  async files(repo) {
    const folder = this.folder(repo);
    const names = text => text.split("\0").filter(Boolean);
    const others = ["ls-files", "-z", "--others", "--exclude-standard"];
    const [all, edited, added, deleted, untracked] = (await Promise.all([
      git(folder, "ls-files", "-z", "--cached", "--others", "--exclude-standard"),
      git(folder, "diff", "-z", "--name-only", "HEAD"),
      git(folder, ...others),
      git(folder, "ls-files", "-z", "--deleted"),
      git(folder, ...others, "--directory"),
    ])).map(names);
    const gone = new Set(deleted);
    const there = list => gone.size ? list.filter(path => !gone.has(path)) : list;
    return {
      all: there(all).slice(0, 50_000), changed: [...there(edited), ...added.filter(path => !edited.includes(path))], added,
      empty: await this.#empty(folder, untracked.filter(path => path.endsWith("/"))),
    };
  }

  /** Git does not know empty folders, but a folder that was just made should be seen. */
  async #empty(folder, waiting) {
    const empty = [];
    for (let seen = 0; waiting.length && seen < MAX_FOLDERS; seen++) {
      const path = waiting.pop();
      const items = await readdir(join(folder, path), { withFileTypes: true }).catch(() => null);
      if (items?.length === 0) empty.push(path);
      for (const item of items ?? []) if (item.isDirectory() && !isGit(item.name) && item.name !== "node_modules") waiting.push(`${path}${item.name}/`);
    }
    return empty.sort();
  }

  /** Git does the searching, so ignored files stay out and no AI is needed. */
  async search(repo, words, exactCase = false) {
    if (typeof words !== "string" || words.length > 500 || /[\r\n\0]/.test(words)) throw new Error("Search for one line of text");
    if (!words.trim()) return { matches: [], more: false };
    const found = await git(this.folder(repo), "grep", "-nzIF", "--column", "--untracked", "--no-color", ...(exactCase ? [] : ["-i"]), "-e", words)
      .catch(error => {
        if (error.code === 1) return "";
        if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new Error("Too much was found. Search for something longer");
        throw error;
      });
    const lines = found.split("\n").slice(0, -1);
    const matches = lines.slice(0, MAX_MATCHES).map(row => {
      const [path, line, bytes, ...rest] = row.split("\0");
      const text = rest.join("\0");
      const at = Buffer.from(text).subarray(0, bytes - 1).toString().length;
      const start = at > 100 ? at - 40 : 0;
      return { path, line: Number(line), column: at + 1, text: text.slice(start, start + 300).trim() };
    });
    return { matches, more: lines.length > MAX_MATCHES };
  }

  async #locate(repo, path) {
    const folder = await realpath(this.folder(repo));
    const file = await realpath(join(folder, path));
    const way = relative(folder, file);
    const parts = way.split(sep);
    if (!way || isAbsolute(path) || isAbsolute(way) || parts[0] === ".." || parts.some(isGit)) {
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

  /** The real place of a path, following links in the folders above it but not the last part itself. */
  async #place(repo, path) {
    const parts = typeof path === "string" ? path.split("/") : [];
    if (!parts.length || isAbsolute(path) || parts.some(part => !part || part === "." || part === ".." || isGit(part))) {
      throw new Error("That is outside the project");
    }
    const folder = await realpath(this.folder(repo));
    let parent = join(folder, ...parts.slice(0, -1));
    let above = parent;
    while (!existsSync(above)) above = dirname(above);
    const real = await realpath(above);
    if (!inside(folder, real) || relative(folder, real).split(sep).some(isGit)) throw new Error("That is outside the project");
    parent = join(real, relative(above, parent));
    return join(parent, parts.at(-1));
  }

  async #free(repo, path) {
    const place = await this.#place(repo, path);
    const bad = path.split("/").find(badName);
    if (bad) throw new Error(`"${bad}" cannot be used as a name`);
    return place;
  }

  /** The place of something that exists, for actions on the thing itself. */
  async entry(repo, path) {
    const place = await this.#place(repo, path);
    await lstat(place).catch(() => { throw new Error("That is no longer there"); });
    return place;
  }

  async create(repo, path, asFolder) {
    const place = await this.#free(repo, path);
    const taken = error => { throw error.code === "EEXIST" ? new Error(`${basename(place)} already exists`) : error; };
    await mkdir(dirname(place), { recursive: true }).catch(taken);
    await (asFolder ? mkdir(place) : writeFile(place, "", { flag: "wx" })).catch(taken);
  }

  async rename(repo, from, to) {
    const old = await this.entry(repo, from);
    const place = await this.#free(repo, to);
    if (old === place) return;
    if (inside(old, place)) throw new Error("A folder cannot go inside itself");
    // Windows and Mac see a.txt and A.txt as the same file, which is fine to rename.
    const there = await lstat(place, { bigint: true }).catch(() => null);
    const same = there && old.toLowerCase() === place.toLowerCase() && (await lstat(old, { bigint: true })).ino === there.ino;
    if (there && !same) throw new Error(`${basename(place)} already exists`);
    await mkdir(dirname(place), { recursive: true });
    await rename(old, place);
  }
}
