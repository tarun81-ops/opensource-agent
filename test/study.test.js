import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Copies } from "../src/main/copies.js";
import { study } from "../src/main/study.js";

function project(files) {
  const root = mkdtempSync(join(tmpdir(), "study-"));
  const copies = new Copies(root, () => "");
  const folder = copies.folder("a/b");
  mkdirSync(folder, { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: folder });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "start");
  return copies;
}

test("a small project is given in full, without what nobody wrote by hand", async () => {
  const copies = project({ "calc.py": "def add(): pass\n", "README.md": "# Calc", "uv.lock": "x", "package-lock.json": "{}", "vendor/x.js": "x", "app.min.js": "x", "logo.svg": "<svg/>" });
  assert.deepEqual(await study(copies, "a/b", "", 1000), { whole: { "README.md": "# Calc", "calc.py": "def add(): pass\n" } });
});

test("a large project becomes a map of what each file defines, the chosen part first", async () => {
  const pad = "\n# pad".repeat(400);
  const copies = project({
    "a/other.go": `func (s *Server) Run() {\n}${pad}`, "b/main.py": `import os\nclass Shape:\n    async def area(self):\n        return 1${pad}`,
    "b/tests/test_main.py": `def test_area(): pass${pad}`, "b/api.ts": `export const load = async () => {};\nexport default class Api {}\nreturn load(1);${pad}`, "c/x.c": `static int count(char *text)\n{\n  call(text);${pad}`,
  });
  const { map, whole } = await study(copies, "a/b", "b", 4000);
  assert.equal(whole, undefined);
  assert.equal(map, [
    "b/api.ts", "  export const load = async () => {};", "  export default class Api {}", "b/main.py", "  class Shape:", "  async def area(self):",
    "b/tests/test_main.py", "  def test_area(): pass", "a/other.go", "  func (s *Server) Run() {", "c/x.c", "  static int count(char *text)",
  ].join("\n"));
});

test("what does not fit in the map is still named or counted", async () => {
  const files = Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`src/deep/file${index}.py`, `def work_${index}(): pass\n${"#".repeat(50)}`]));
  const { map } = await study(project(files), "a/b", "", 3000);
  assert.ok(map.length <= 1500);
  assert.match(map, /src\/deep\/ and below: \d+ more source files$/);
});
