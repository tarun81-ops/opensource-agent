import test from "node:test";
import assert from "node:assert/strict";
import { findProgram } from "../src/main/programs.js";

test("Windows programs come only from full PATH folders, never from an open project", () => {
  const files = new Set(["git.exe", ".\\git.exe", "C:\\Git\\cmd\\git.exe"]);
  const find = Path => findProgram("git", { platform: "win32", env: { Path }, exists: path => files.has(path) });
  assert.equal(find(".;;tools;C:\\Other;C:\\Git\\cmd"), "C:\\Git\\cmd\\git.exe");
  assert.throws(() => find(".;C:\\Other"), { code: "ENOENT" });
});

test("other systems use the normal lookup", () => {
  assert.equal(findProgram("git", { platform: "linux" }), "git");
});
