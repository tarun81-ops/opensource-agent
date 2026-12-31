import { posix } from "node:path";

const GUIDE = /^contributing(\.(md|mdx|markdown|rst|adoc|txt))?$/i;
const AGENTS = [/^agents\.md$/i, /^claude\.md$/i];
const POLICY = /^ai[-_]?policy\.md$/i;
const TEMPLATE = /^pull_request_template(\.(md|txt))?$/i;
// What decides whether a change is taken counts most, because it is short and easily lost in a long guide.
const DECIDES = /\bAI\b|\bLLMs?\b|accepted|not accept|approv|assigned|will be closed|are closed|before opening|open an issue/gi;
const MATTERS = /pull requests?|\bPRs?\b|commit|change ?log|changeset|news|release note|style|lint|format|\btests?\b|title|branch|sign[- ]?off|\bCLA\b|convention|naming|generated|\bmust\b|do not|don['’]t|never/gi;
const LINK = /\]\(([^()\s#]{1,200}\.(?:md|rst|adoc|txt))(?:#[^()\s]{0,200})?\)/gi;
const READ_LIMIT = 200_000;
const SHORT = 1500;

/** Leaves hidden comments out. A search with a pattern would be slow on many comments that never end. */
function visible(text) {
  let shown = "", at = 0;
  for (let from; (from = text.indexOf("<!--", at)) >= 0;) {
    const end = text.indexOf("-->", from);
    if (end < 0) break;
    shown += text.slice(at, from);
    at = end + 3;
  }
  return (shown + text.slice(at)).trim();
}

/** Shortens a long guide by leaving out the sections that say the least about how a change must look. */
export function important(guide, limit) {
  const text = visible(guide.slice(0, READ_LIMIT));
  if (text.length <= limit) return text;
  const byHeading = text.split(/^(?=#{1,6} \S)/m);
  const sections = (byHeading.length > 2 ? byHeading : text.split(/\n{2,}/)).map((section, at) => {
    const [heading] = section.split("\n", 1);
    const words = section.match(MATTERS)?.length ?? 0;
    return { at, section: section.trim().slice(0, limit / 2), rank: (heading.match(MATTERS)?.length ?? 0) * 10 + words / Math.sqrt(section.length + 100) * 20 + Math.min(section.match(DECIDES)?.length ?? 0, 5) * 12 };
  });
  const kept = [];
  let room = limit;
  for (const part of sections.sort((a, b) => b.rank - a.rank || a.at - b.at)) {
    if (part.section.length + 2 > room) continue;
    kept.push(part);
    room -= part.section.length + 2;
  }
  return kept.sort((a, b) => a.at - b.at).map(({ section }) => section).join("\n\n");
}

/** What the project asks of a change: its guides for people and for coding agents, and its pull request template. */
export async function readRules(copies, repo, tracked, part = "") {
  const known = new Set(tracked);
  const find = (pattern, ...folders) => folders.flatMap(folder => tracked.find(path => posix.dirname(path) === (folder || ".") && pattern.test(posix.basename(path))) ?? []);
  const first = (pattern, ...folders) => find(pattern, ...folders).slice(0, 1);
  const own = part ? [part] : [];
  // As it was before the fix, so a change cannot loosen the rules it is checked against.
  const read = async path => {
    const { text, original } = await copies.read(repo, path).catch(() => ({ text: "" }));
    return (original || text).slice(0, READ_LIMIT);
  };
  const files = [], texts = [];
  const add = async (path, limit) => {
    if (files.includes(path)) return "";
    const text = await read(path);
    if (!text.trim()) return "";
    files.push(path);
    texts.push(`=== ${path} ===\n${important(text, limit)}`);
    return text;
  };
  for (const path of [...first(GUIDE, "", ".github", "docs"), ...find(GUIDE, ...own)]) {
    const text = await add(path, 16_000);
    if (!text || text.length > SHORT) continue;
    const linked = [...text.matchAll(LINK)].map(([, link]) => posix.normalize(link.startsWith("/") ? link.slice(1) : posix.join(posix.dirname(path), link)));
    for (const other of linked.filter(link => known.has(link)).slice(0, 2)) await add(other, 8000);
  }
  for (const folder of ["", ...own]) {
    // Often one of the two only points to the other.
    const both = await Promise.all(AGENTS.flatMap(pattern => find(pattern, folder)).map(async path => ({ path, size: (await read(path)).length })));
    const [longest] = both.sort((a, b) => b.size - a.size);
    if (longest) await add(longest.path, 6000);
  }
  for (const path of first(POLICY, "", ".github")) await add(path, 3000);
  const [form] = first(TEMPLATE, ".github", "", "docs");
  const template = form ? (await read(form)).trim().slice(0, 5000) : "";
  if (template) files.push(form);
  return { files, text: texts.join("\n\n"), template };
}
