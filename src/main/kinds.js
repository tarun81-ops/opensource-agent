// Official images only: one per language, with the version chosen for the project.
const LANGUAGES = [
  "python:3\\.(9|1\\d)(-slim)?", "node:(20|22|24|26)(-slim)?", "golang:1(\\.\\d\\d)?", "rust:1(\\.\\d{2,3})?",
  "maven:3-eclipse-temurin-(8|11|17|21|25)", "eclipse-temurin:(8|11|17|21|25)-jdk", "ruby:(2\\.7|[34]\\.\\d)", "php:(7\\.4|8\\.\\d)-cli", "composer:2(\\.\\d)?",
  "mcr\\.microsoft\\.com/dotnet/sdk:(6|8|9|10)\\.0", "gcc:1\\d", "elixir:1\\.\\d\\d", "dart:3(\\.\\d{1,2})?", "swift:[56]\\.\\d{1,2}", "perl:5\\.\\d\\d", "haskell:9(\\.\\d{1,2})?", "julia:1(\\.\\d{1,2})?",
];
export const IMAGE = new RegExp(`^(${LANGUAGES.join("|")})$`);

/** Databases a project's tests may need. Each runs as its own ordinary user, on the same closed network as the tests. */
const SERVICES = [
  { image: /^postgres:1[4-7]$/, user: "postgres", settings: /^POSTGRES_(USER|PASSWORD|DB)=/, ready: ["pg_isready", "-h", "127.0.0.1"] },
  { image: /^mysql:8\.(0|4)$/, user: "mysql", settings: /^MYSQL_(ROOT_PASSWORD|DATABASE|USER|PASSWORD|ALLOW_EMPTY_PASSWORD)=/, ready: ["mysqladmin", "ping", "-h", "127.0.0.1"] },
  { image: /^mariadb:1[01]$/, user: "mysql", settings: /^MARIADB_(ROOT_PASSWORD|DATABASE|USER|PASSWORD|ALLOW_EMPTY_ROOT_PASSWORD)=/, ready: ["healthcheck.sh", "--connect"] },
  { image: /^redis:[78]$/, user: "redis", settings: /^$/, ready: ["redis-cli", "ping"] },
  { image: /^mongo:[78]$/, user: "mongodb", settings: /^MONGO_INITDB_(ROOT_USERNAME|ROOT_PASSWORD|DATABASE)=/, ready: ["mongosh", "--quiet", "--eval", "db.version()"] },
];
export const MAX_SERVICES = 3;

export function service({ image, settings = [] }) {
  const known = SERVICES.find(item => item.image.test(image));
  return known && settings.every(setting => known.settings.test(setting)) ? { ...known, image, settings } : undefined;
}

export const PROJECT = /^(package\.json|pyproject\.toml|setup\.py|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(\.kts)?|Gemfile|composer\.json|mix\.exs|pubspec\.yaml|Package\.swift|stack\.yaml|cabal\.project|cpanfile|Makefile\.PL|[^/]+\.(csproj|fsproj|sln|slnx|gemspec|cabal))$/;
export const CODE = /\.(py|[cm]?[jt]sx?|vue|svelte|go|rs|java|kts?|scala|rb|php|cs|fs|vb|c|cc|cpp|h|hpp|exs?|erl|dart|swift|p[lm]|hs|jl|lua|r|sh|zig|nim|clj|ml)$/i;

/** Why a project's tests can never run in a Linux container. Read from the file names alone, so it costs nothing. */
export function blocker(paths, part = "") {
  const own = part ? paths.filter(path => path.startsWith(`${part}/`)).map(path => path.slice(part.length + 1)) : paths;
  const names = own.map(path => path.slice(path.lastIndexOf("/") + 1));
  const projects = names.filter(name => PROJECT.test(name));
  if (own.some(path => /(^|\/)ProjectSettings\/ProjectVersion\.txt$/.test(path))) return "This is a Unity game, and its tests need the Unity editor.";
  const gradle = projects.filter(name => name.startsWith("build.gradle"));
  const android = own.filter(path => /(^|\/)src\/main\/AndroidManifest\.xml$/.test(path)).length;
  if (gradle.length && gradle.length === projects.length && android * 2 >= gradle.length) return "This is an Android app, and its tests need the Android tools.";
  if (!projects.length && own.some(path => /\.xcodeproj\//.test(path))) return "This is an Apple app, and its tests need a Mac.";
  return projects.length || own.some(path => CODE.test(path)) ? undefined : "It holds no program code, so there are no tests that could prove a fix.";
}

/** True when a test command ended well only because it found no tests. A shortened output proves nothing. */
export function ranNothing(output) {
  const go = /\[no test files\]|\[no tests to run\]/.test(output) && !/^ok\s+\S+\s+(?!.*\[no tests to run\])/m.test(output);
  const rust = /^running 0 tests$/m.test(output) && !/^running [1-9]\d* tests?$/m.test(output);
  const other = /No tests? (to run|(were )?(found|ran|executed)|is available)|:test NO-SOURCE|^0 (tests|examples|runs)\b/im.test(output)
    && !/Tests run: [1-9]|:test$|\b[1-9]\d* (tests?|passed|passing|examples?|runs?)\b|Passed:\s+[1-9]/im.test(output);
  return go || rust || other;
}
