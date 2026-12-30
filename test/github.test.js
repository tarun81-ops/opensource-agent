import test from "node:test";
import assert from "node:assert/strict";
import { GitHub, parseRepo } from "../src/main/github.js";

const reply = (body, init) => new Response(typeof body === "string" ? body : JSON.stringify(body), init);

test("repo names and GitHub links are understood", () => {
  for (const text of ["pallets/click", " https://github.com/pallets/click ", "github.com/pallets/click.git", "https://github.com/pallets/click/issues/12",
    "http://github.com/pallets/click", "https://www.github.com/pallets/click/", "git@github.com:pallets/click.git"]) {
    assert.equal(parseRepo(text), "pallets/click", text);
  }
});

test("anything that is not a plain repo name is refused", () => {
  for (const text of ["", "click", "a/b is:pr", "a/..", "../b", "a/b\nc", "https://evil.example/a/b", "https://github.com.evil.example/a/b", "-a/b", "a/b c"]) {
    assert.equal(parseRepo(text), null, text);
  }
});

test("the token goes to the GitHub API and nowhere else", async () => {
  const seen = [];
  const github = new GitHub({ token: "secret", fetch: async (url, options) => {
    seen.push([new URL(url).host, options.headers.Authorization, options.redirect]);
    return reply({ items: [] });
  } });
  await github.search("is:open");
  await github.file("a/b", "README.md");
  assert.deepEqual(seen, [["api.github.com", "Bearer secret", "error"], ["raw.githubusercontent.com", undefined, "follow"]]);
});

test("every page of results is read", async () => {
  const github = new GitHub({ fetch: async url => {
    const page = Number(new URL(url).searchParams.get("page"));
    return reply({ items: Array.from({ length: page < 3 ? 100 : 7 }, () => ({})) });
  } });
  assert.equal((await github.searchAll("x")).length, 207);
});

test("the number of results is asked for without reading them", async () => {
  let asked;
  const github = new GitHub({ fetch: async url => { asked = new URL(url); return Response.json({ total_count: 6297, items: [] }); } });
  assert.equal(await github.count("is:open"), 6297);
  assert.equal(asked.searchParams.get("per_page"), "1");
});

test("a missing file is null and an oversized one is an error", async () => {
  assert.equal(await new GitHub({ fetch: async () => reply("", { status: 404 }) }).file("a/b", "x"), null);
  const big = new GitHub({ fetch: async () => reply("x".repeat(3000)), maxBytes: 1000 });
  await assert.rejects(big.file("a/b", "x"), /too large/);
});

test("a search limit is waited out", async () => {
  let calls = 0;
  const waits = [];
  const github = new GitHub({
    wait: async ms => waits.push(ms),
    fetch: async () => ++calls === 1 ? reply("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "retry-after": "2" } }) : reply({ items: [] }),
  });
  await github.search("x");
  assert.deepEqual(waits, [2000]);
});

test("a fork leads to the project it was copied from", async () => {
  const seen = [];
  const github = new GitHub({ fetch: async url => {
    seen.push(url);
    return reply(url.endsWith("/me/click") ? { full_name: "me/click", fork: true, source: { full_name: "pallets/click" } } : { full_name: "pallets/click", fork: false });
  } });
  assert.deepEqual(await github.original("me/click"), { name: "pallets/click", fork: true });
  assert.deepEqual(await github.original("Pallets/Click"), { name: "pallets/click", fork: false });
  assert.deepEqual(seen, ["https://api.github.com/repos/me/click", "https://api.github.com/repos/Pallets/Click"]);
});

test("a project that GitHub does not know is null, and other trouble is an error", async () => {
  assert.equal(await new GitHub({ fetch: async () => reply("{}", { status: 404 }) }).original("a/b"), null);
  await assert.rejects(new GitHub({ fetch: async () => reply("{}", { status: 500 }) }).original("a/b"), /error 500/);
  await assert.rejects(new GitHub({ fetch: async () => reply({ full_name: "a/b is:pr" }) }).original("a/b"), /project name/);
});
