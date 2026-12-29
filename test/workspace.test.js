import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from "../src/main/workspace.js";

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" });

function project() {
  const root = mkdtempSync(join(tmpdir(), "contributions-"));
  const source = join(root, "source");
  mkdirSync(join(source, "src"), { recursive: true });
  git(source, "init", "-q");
  writeFileSync(join(source, "src", "a.py"), "print(1)\n");
  writeFileSync(join(source, "image.bin"), Buffer.from([0, 1, 2]));
  writeFileSync(join(root, "secret.txt"), "secret");
  symlinkSync(join(root, "secret.txt"), join(source, "link.txt"));
  symlinkSync(root, join(source, "folder"));
  git(source, "add", ".");
  git(source, "commit", "-qm", "first");
  return { root, workspace: new Workspace(join(root, "projects"), () => source) };
}

test("a project is downloaded once and its files can be edited", async () => {
  const { workspace } = project();
  await workspace.open("a/b");
  await workspace.save("a/b", "src/a.py", "print(2)\n", "print(1)\n");
  await workspace.open("a/b");
  assert.deepEqual(await workspace.read("a/b", "src/a.py"), { text: "print(2)\n", original: "print(1)\n" });
  const files = await workspace.files("a/b");
  assert.deepEqual(files.changed, ["src/a.py"]);
  assert.ok(files.all.includes("src/a.py"));
});

test("nothing outside the project can be read or changed", async () => {
  const { root, workspace } = project();
  await workspace.open("a/b");
  for (const path of ["../../../secret.txt", "/etc/passwd", "link.txt", "folder/secret.txt", ".git/config", "src/../.git/config", ".GIT/config", ""]) {
    await assert.rejects(workspace.read("a/b", path), undefined, path);
    await assert.rejects(workspace.save("a/b", path, "x", "secret"), undefined, path);
  }
  assert.equal(readFileSync(join(root, "secret.txt"), "utf8"), "secret");
});

test("binary files are refused instead of being damaged", async () => {
  const { workspace } = project();
  await workspace.open("a/b");
  await assert.rejects(workspace.read("a/b", "image.bin"), /not a text file/);
});

test("a project whose name ends in .partial is not deleted by another download", async () => {
  const { workspace } = project();
  await workspace.open("a/b.partial");
  await workspace.open("a/b");
  assert.ok(existsSync(join(workspace.folder("a/b.partial"), "src", "a.py")));
});

test("a failed download leaves nothing that looks finished", async () => {
  const root = mkdtempSync(join(tmpdir(), "contributions-"));
  const workspace = new Workspace(root, () => join(root, "missing"));
  await assert.rejects(workspace.open("a/b"), /could not be downloaded/);
  assert.equal(existsSync(workspace.folder("a/b")), false);
});

test("a change made elsewhere is not overwritten", async () => {
  const { workspace } = project();
  const folder = await workspace.open("a/b");
  writeFileSync(join(folder, "src", "a.py"), "from the terminal\n");
  await assert.rejects(workspace.save("a/b", "src/a.py", "mine\n", "print(1)\n"), /changed outside the editor/);
  assert.equal(readFileSync(join(folder, "src", "a.py"), "utf8"), "from the terminal\n");
});

test("search finds plain text in every file, new ones included", async () => {
  const { workspace } = project();
  await workspace.open("a/b");
  writeFileSync(join(workspace.folder("a/b"), "new file.py"), "x = 1\nPrint(2) # (a.b)\n");
  assert.deepEqual((await workspace.search("a/b", "print(")).matches, [
    { path: "new file.py", line: 2, column: 1, text: "Print(2) # (a.b)" },
    { path: "src/a.py", line: 1, column: 1, text: "print(1)" },
  ]);
  assert.deepEqual((await workspace.search("a/b", "print(", true)).matches.map(match => match.path), ["src/a.py"]);
  assert.deepEqual((await workspace.search("a/b", "(axb)")).matches, []);
  assert.deepEqual((await workspace.search("a/b", "--open-files-in-pager=touch x")).matches, []);
});

test("search cuts long lists and long lines, and refuses odd input", async () => {
  const { workspace } = project();
  await workspace.open("a/b");
  writeFileSync(join(workspace.folder("a/b"), "many.txt"), `${"-".repeat(5000)}word\n${"word\n".repeat(900)}`);
  const { matches, more } = await workspace.search("a/b", "word");
  assert.equal(matches.length, 500);
  assert.equal(more, true);
  assert.ok(matches[0].text.length <= 300 && matches[0].text.includes("word"));
  assert.deepEqual((await workspace.search("a/b", "  ")).matches, []);
  await assert.rejects(workspace.search("a/b", "a\nb"), /one line/);
  await assert.rejects(workspace.search("a/b", 5), /one line/);
});
