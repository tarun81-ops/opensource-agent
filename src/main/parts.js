import { PROJECT } from "./kinds.js";

const SIDE = /(^|\/)(examples?|docs?|tests?|__tests__|fixtures|vendor|node_modules)(\/|$)/i;
const SETUP = [
  "pyproject.toml", "setup.py", "setup.cfg", "tox.ini", "noxfile.py", "requirements.txt", "requirements-dev.txt", "requirements/tests.txt", "package.json",
  "Makefile", "package-lock.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock", "uv.lock", ".nvmrc", ".python-version",
  "go.mod", "Cargo.toml", "rust-toolchain.toml", "rust-toolchain", "pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts", "gradlew", "gradle/wrapper/gradle-wrapper.properties",
  "Gemfile", "Rakefile", ".ruby-version", ".rspec", "composer.json", "phpunit.xml", "phpunit.xml.dist", "global.json", "Directory.Build.props", "mix.exs", ".tool-versions",
  "CMakeLists.txt", "meson.build", "pubspec.yaml", "Package.swift", "docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml",
];
const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const MAX_WORKFLOWS = 3;

const folderOf = path => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** The projects in a repo, and the one each file belongs to. Undefined when the repo is one project. */
function projects(paths) {
  const parts = new Set(paths.filter(path => PROJECT.test(path.slice(path.lastIndexOf("/") + 1))).map(folderOf));
  if (parts.has("") || !parts.size) return;
  // A .NET project is tested through the solution above it.
  const solutions = new Set(paths.filter(path => /\.slnx?$/.test(path)).map(folderOf));
  for (const part of parts) if (!solutions.has(part) && [...solutions].some(folder => part.startsWith(`${folder}/`))) parts.delete(part);
  const usable = [...parts].filter(part => /^[\w@][\w@./-]*$/.test(part) && !SIDE.test(part));
  const nearest = path => {
    let folder = folderOf(path);
    while (folder && !usable.includes(folder)) folder = folderOf(folder);
    return folder;
  };
  return { usable, nearest };
}

/** The project that holds most of these files. Empty when none does. */
export function partOf(paths, files) {
  const { nearest } = projects(paths) ?? {};
  const counts = new Map();
  for (const part of nearest ? files.map(nearest).filter(Boolean) : []) counts.set(part, (counts.get(part) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/** The other projects that these files are in. */
export function besides(paths, files, part) {
  const { nearest } = projects(paths) ?? {};
  return nearest ? [...new Set(files.map(nearest))].filter(found => found && found !== part) : [];
}

/** Large repos hold several projects. This finds the one an issue is about, without AI. The top folder is "". */
export function findPart(paths, { title, body }, places) {
  const { usable, nearest } = projects(paths) ?? {};
  if (!usable) return "";
  const text = `${title}\n${body}`.toLowerCase();
  const points = new Map(usable.map(part => [part, 0]));
  const add = (part, amount) => points.has(part) && points.set(part, points.get(part) + amount);
  for (const path of paths) add(nearest(path), 1 / paths.length);
  for (const path of new Set(places.map(line => line.split(":")[0]))) add(nearest(path), 1);
  for (const part of usable) {
    if (text.includes(part.toLowerCase())) add(part, 1000);
    // A folder like python-sdk is often written as "Python SDK".
    else if (part.toLowerCase().split("/").some(name => name.includes("-") && text.replaceAll("-", " ").includes(name.replaceAll("-", " ")))) add(part, 100);
  }
  return [...points].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/** Only the parts of package.json that say how to install and test. */
function short(path, text) {
  if (/lock|gradlew$/.test(path)) return text.slice(0, 100);
  if (!path.endsWith("package.json")) return text.slice(0, 6000);
  try {
    const { scripts, engines, packageManager, workspaces, type, devDependencies, jest } = JSON.parse(text);
    return JSON.stringify({ scripts, engines, packageManager, workspaces, type, devDependencies, jest }).slice(0, 6000);
  } catch {
    return text.slice(0, 6000);
  }
}

/** The files that say how one part is installed and tested. The maintainers' own automation says it best. */
export async function setupFiles(copies, repo, paths, part, guide) {
  const files = {};
  const read = async path => (await copies.read(repo, path).catch(() => null))?.text;
  const known = new Set(paths);
  for (const path of [...SETUP.map(name => part ? `${part}/${name}` : name), guide]) {
    const text = known.has(path) && await read(path);
    if (text) files[path] = short(path, text);
  }
  for (const path of paths.filter(path => /\.(sln|slnx|csproj|fsproj|gemspec|cabal)$/.test(path) && (!part || path.startsWith(`${part}/`))).slice(0, 12)) {
    const text = await read(path);
    if (text) files[path] = text.slice(0, 1500);
  }
  const workflows = [];
  for (const path of paths.filter(path => WORKFLOW.test(path)).slice(0, 80)) {
    const text = await read(path);
    if (!text || !/\b(test|tests|pytest|vitest|jest|tox|nox|rspec|phpunit|ctest|gradlew|mvnw?|check)\b/i.test(text)) continue;
    const about = !part || new RegExp(`${part.replace(/[.]/g, "\\.")}(?![\\w-])`).test(text);
    if (about) workflows.push({ path, text, rank: (/unit/i.test(text) ? 2 : 0) + (/test|ci\b/i.test(path) ? 1 : 0) - (/publish|deploy|release/i.test(path) ? 3 : 0) });
  }
  for (const { path, text } of workflows.sort((a, b) => b.rank - a.rank).slice(0, MAX_WORKFLOWS)) files[path] = text.slice(0, 9000);
  return files;
}
