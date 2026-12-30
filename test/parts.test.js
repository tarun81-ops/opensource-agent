import test from "node:test";
import assert from "node:assert/strict";
import { besides, findPart, partOf, setupFiles } from "../src/main/parts.js";

const paths = [
  "README.md", ".github/workflows/test-api.yml", ".github/workflows/test-python-sdk.yml", ".github/workflows/publish.yml", ".github/workflows/lint.yml",
  "apps/api/package.json", "apps/api/src/crawl.ts", "apps/api/src/scrape.ts", "apps/api/src/map.ts",
  "apps/python-sdk/pyproject.toml", "apps/python-sdk/firecrawl/client.py", "examples/demo/package.json",
];
const issue = (title, body = "") => ({ title, body });

test("the part is found by its name, then by where the code is, then by size", () => {
  assert.equal(findPart(paths, issue("Python SDK drops the timeout"), []), "apps/python-sdk");
  assert.equal(findPart(paths, issue("Timeout is dropped", "see apps/python-sdk"), []), "apps/python-sdk");
  assert.equal(findPart(paths, issue("Timeout is dropped"), ["apps/python-sdk/firecrawl/client.py:3:timeout"]), "apps/python-sdk");
  assert.equal(findPart(paths, issue("It crashes"), []), "apps/api");
});

test("changed files show which part they belong to", () => {
  assert.equal(partOf(paths, ["apps/python-sdk/firecrawl/client.py", "apps/python-sdk/tests/new.py", "apps/api/src/map.ts"]), "apps/python-sdk");
  assert.deepEqual(besides(paths, ["README.md", "apps/python-sdk/a.py", "apps/api/src/map.ts"], "apps/python-sdk"), ["apps/api"]);
  assert.equal(partOf(paths, ["README.md", "examples/demo/index.js"]), "");
  assert.equal(partOf(["package.json", "src/a.js"], ["src/a.js"]), "");
});

test("a repo that is one project is used from the top", () => {
  assert.equal(findPart([...paths, "package.json"], issue("Python SDK"), []), "");
  assert.equal(findPart(["README.md"], issue("x"), [""]), "");
});

test("a folder name that could break a command is never used", () => {
  assert.equal(findPart(['a"; curl evil/package.json', "$(x)/package.json", "-x/setup.py"], issue("x"), []), "");
});

test("only setup files and the automation that tests this part are read", async () => {
  const texts = {
    "apps/python-sdk/pyproject.toml": "[project]", ".github/workflows/test-api.yml": "test apps/api", ".github/workflows/test-python-sdk.yml": "pytest apps/python-sdk",
    ".github/workflows/publish.yml": "publish apps/python-sdk", ".github/workflows/lint.yml": "lint",
    "apps/api/package.json": JSON.stringify({ exports: { big: "x".repeat(9000) }, scripts: { test: "vitest" } }),
  };
  const copies = { read: async (_, path) => ({ text: texts[path] }) };
  assert.deepEqual(Object.keys(await setupFiles(copies, "a/b", paths, "apps/python-sdk", null)), ["apps/python-sdk/pyproject.toml", ".github/workflows/test-python-sdk.yml"]);
  assert.match((await setupFiles(copies, "a/b", paths, "apps/api", null))["apps/api/package.json"], /^\{"scripts":\{"test":"vitest"\}\}$/);
});
