import test from "node:test";
import assert from "node:assert/strict";
import { important, readRules } from "../src/main/rules.js";

const project = files => ({
  read: async (repo, path) => {
    if (!(path in files)) throw new Error("There is no such file");
    return { text: files[path], original: files[path] };
  },
});
const rules = (files, part = "") => readRules(project(files), "a/b", Object.keys(files), part);

test("the guide, the file for agents and the pull request template are read, whatever their spelling", async () => {
  const { files, text, template } = await rules({ "docs/contributing.rst": "Use tabs.", "AGENTS.md": "Run fmt.", "CLAUDE.md": "Run fmt.", ".github/PULL_REQUEST_TEMPLATE.md": "## Why\n<!-- say why -->", "src/contributing.py": "x" });
  assert.deepEqual(files, ["docs/contributing.rst", "AGENTS.md", ".github/PULL_REQUEST_TEMPLATE.md"]);
  assert.match(text, /docs\/contributing\.rst[^]*Use tabs\.[^]*AGENTS\.md[^]*Run fmt\./);
  assert.match(template, /say why/);
});

test("a part's own rules are read besides those of the whole project", async () => {
  const files = { "CONTRIBUTING.md": "Whole.", "apps/api/CONTRIBUTING.md": "Part.", "apps/web/CONTRIBUTING.md": "Other." };
  assert.deepEqual((await rules(files, "apps/api")).files, ["CONTRIBUTING.md", "apps/api/CONTRIBUTING.md"]);
  assert.deepEqual((await rules(files)).files, ["CONTRIBUTING.md"]);
});

test("a short guide that only points elsewhere is followed, but not out of the project", async () => {
  const files = { ".github/CONTRIBUTING.md": "See [the guide](../docs/dev/guide.md#start), [this](../../../etc/passwd.md) and [that](https://example.com/x.md).", "docs/dev/guide.md": "Add a news entry." };
  const found = await rules(files);
  assert.deepEqual(found.files, [".github/CONTRIBUTING.md", "docs/dev/guide.md"]);
  assert.match(found.text, /Add a news entry/);
});

test("of the two files for agents, the one that only points to the other is left out", async () => {
  assert.deepEqual((await rules({ "AGENTS.md": "@CLAUDE.md", "CLAUDE.md": "Use tabs and run the formatter." })).files, ["CLAUDE.md"]);
});

test("what a guide says about AI and accepted issues is kept", () => {
  const filler = name => `## ${name}\n\n${"Run the tests, commit, and test again. ".repeat(60)}`;
  const kept = important(`${filler("One")}\n\n## Use of AI\n\nSay so when you used it.\n\n${filler("Two")}\n\n## What we take\n\nOnly work on accepted issues.\n\n${filler("Three")}`, 3000);
  assert.match(kept, /Say so when you used it[^]*accepted issues/);
});

test("a project without rules gives none", async () => {
  assert.deepEqual(await rules({ "README.md": "x" }), { files: [], text: "", template: "" });
});

test("a long guide keeps what a change must follow, even at its end", () => {
  const guide = `# Contributing\n\n${["History", "Sponsors", "Community"].map(name => `## ${name}\n\n${"We like people. ".repeat(500)}`).join("\n\n")}\n\n## Pull requests\n\nEvery pull request must add a changelog entry.\n\n## Code style\n\nUse tabs.`;
  const kept = important(guide, 4000);
  assert.ok(kept.length <= 4000);
  assert.match(kept, /must add a changelog entry[^]*Use tabs/);
  assert.equal(important("short\n<!-- hidden -->", 4000), "short");
});

test("a hostile guide is read quickly", () => {
  for (const guide of ["# ".repeat(200_000), "<!--".repeat(100_000), "[a](".repeat(100_000), "\n#".repeat(200_000)]) {
    const start = performance.now();
    important(guide, 4000);
    assert.ok(performance.now() - start < 500, guide.slice(0, 6));
  }
});
