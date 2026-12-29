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

test("files and folders can be made, renamed and listed", async () => {
  const { workspace } = project();
  const folder = await workspace.open("a/b");
  await workspace.create("a/b", "src/new/b.py", false);
  await workspace.create("a/b", "src/empty/deep", true);
  assert.equal(readFileSync(join(folder, "src/new/b.py"), "utf8"), "");
  await workspace.rename("a/b", "src/a.py", "src/c.py");
  const files = await workspace.files("a/b");
  assert.ok(files.all.includes("src/c.py") && !files.all.includes("src/a.py"), "a file that is gone is not listed");
  assert.deepEqual(files.added.toSorted(), ["src/c.py", "src/new/b.py"]);
  assert.deepEqual(files.empty, ["src/empty/deep/"]);
  await workspace.rename("a/b", "src/new", "src/old");
  assert.ok(existsSync(join(folder, "src/old/b.py")));
});

test("making or renaming never replaces a file", async () => {
  const { workspace } = project();
  const folder = await workspace.open("a/b");
  await workspace.create("a/b", "b.py", false);
  await assert.rejects(workspace.create("a/b", "src/a.py", false), /already/);
  await assert.rejects(workspace.create("a/b", "src", true), /already/);
  await assert.rejects(workspace.rename("a/b", "b.py", "src/a.py"), /already/);
  assert.equal(readFileSync(join(folder, "src/a.py"), "utf8"), "print(1)\n");
});

test("making, renaming and deleting stay inside the project", async () => {
  const { root, workspace } = project();
  const folder = await workspace.open("a/b");
  for (const path of ["../x", "/tmp/x", "folder/x", ".git/x", ".GIT/hooks/x", "src/../../x", "git~1/x", "", ".", "src/", "a:b", "con.txt", "end.", "a\\..\\..\\x", "a\nb", 7]) {
    await assert.rejects(workspace.create("a/b", path, false), Error, String(path));
    await assert.rejects(workspace.rename("a/b", "src/a.py", path), Error, String(path));
  }
  for (const path of ["../source", ".git", "folder/secret.txt", "", ".", "src/../.git", "missing"]) {
    await assert.rejects(workspace.entry("a/b", path), Error, path);
    await assert.rejects(workspace.rename("a/b", path, "ok"), Error, path);
  }
  await assert.rejects(workspace.rename("a/b", "src", "src/inner"), /inside itself/);
  assert.equal(await workspace.entry("a/b", "link.txt"), join(folder, "link.txt"), "a link is itself, not what it points to");
  assert.ok(existsSync(join(root, "secret.txt")) && existsSync(join(folder, "src/a.py")));
});
