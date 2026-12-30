import { CODE } from "./kinds.js";

const TEXT = /\.(md|rst|toml|ya?ml|json|cfg|ini)$/i;
const MADE = /(^|\/)(node_modules|vendor|third_party|dist|build|out|generated|__generated__|__snapshots__|fixtures|\.git[^/]*)\/|[.-]min\.\w+$|\.(pb|generated|gen|g)\.\w+$|_pb2\w*\.py$|(^|\/)[^/]*lock[^/]*\.(json|ya?ml|toml)$/i;
const LAST = /(^|\/)(tests?|__tests__|spec|examples?|docs?|samples?|benchmarks?)\//i;
const MAX_FILE = 100_000;
const MAX_LINE = 90;

const folderOf = path => path.split("/").slice(0, 2).join("/");

/**
 * Lets Claude know the whole project before a hard fix. A small project is given in full.
 * A large one becomes a map of every source file and what it defines, made without AI.
 */
export async function study(copies, repo, part, room) {
  const files = (await copies.sizes(repo)).filter(({ path, size }) => !MADE.test(path) && size <= MAX_FILE);
  const all = files.filter(({ path }) => CODE.test(path) || TEXT.test(path));
  if (all.reduce((sum, { size }) => sum + size, 0) <= room) {
    const texts = {};
    for (const { path } of all) texts[path] = (await copies.read(repo, path).catch(() => null))?.text;
    return { whole: texts };
  }
  const near = path => (part && path.startsWith(`${part}/`) ? 0 : 2) + (LAST.test(path) ? 1 : 0);
  const code = files.map(({ path }) => path).filter(path => CODE.test(path)).sort((a, b) => near(a) - near(b));
  const defined = await copies.definitions(repo);
  const lines = [], left = new Map();
  let used = 0;
  const add = (text, limit) => used + text.length < limit && (used += text.length + 1, lines.push(text));
  for (const path of code) {
    const inside = (defined.get(path) ?? []).map(line => `  ${line.trim().slice(0, MAX_LINE)}`);
    // The last part of the room is kept for names alone, so that no folder stays unseen.
    if (!add([path, ...inside].join("\n"), room * 0.4) && !add(path, room * 0.48)) left.set(folderOf(path), (left.get(folderOf(path)) ?? 0) + 1);
  }
  for (const [folder, count] of left) add(`${folder}/ and below: ${count} more source files`, room * 0.5);
  return { map: lines.join("\n") };
}
