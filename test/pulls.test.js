import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Copies } from "../src/main/copies.js";
import { checkText, readPulls, sendPull } from "../src/main/pulls.js";

const person = (login, authorAssociation, more) => ({ author: { login, __typename: "User" }, authorAssociation, ...more });
const pull = more => ({
  number: 1, title: "Fix", state: "OPEN", isDraft: false, updatedAt: "2026-01-09", repository: { nameWithOwner: "a/b" }, reviewDecision: null,
  comments: { nodes: [] }, reviews: { nodes: [] }, commits: { nodes: [{ commit: { committedDate: "2026-01-02", statusCheckRollup: { state: "PENDING" } } }] }, ...more,
});
const comments = (...nodes) => ({ comments: { nodes } });
const reply = more => readPulls({ search: { nodes: [pull(more)] } }, "me")[0].reply;

test("a maintainer waits only while nobody has answered them", () => {
  const asked = person("boss", "MEMBER", { bodyText: "Add a test?", createdAt: "2026-01-03" });
  assert.deepEqual(reply(comments(asked)), { from: "boss", text: "Add a test?", at: "2026-01-03" });
  assert.equal(reply(comments(asked, person("me", "CONTRIBUTOR", { bodyText: "Done", createdAt: "2026-01-04" }))), null);
  assert.equal(reply({ ...comments(asked), commits: { nodes: [{ commit: { committedDate: "2026-01-05" } }] } }), null, "a new commit is an answer");
  assert.equal(reply(comments(person("passer", "NONE", { bodyText: "+1", createdAt: "2026-01-03" }))), null);
  assert.equal(reply(comments({ ...asked, author: { login: "ci", __typename: "Bot" } })), null);
  assert.equal(reply({ ...comments(asked), state: "MERGED" }), null);
  assert.equal(reply({ reviews: { nodes: [person("boss", "OWNER", { state: "APPROVED", bodyText: "Nice", submittedAt: "2026-01-03" })] } }), null);
  assert.equal(reply({ reviews: { nodes: [person("boss", "OWNER", { state: "CHANGES_REQUESTED", bodyText: "", submittedAt: "2026-01-03" })] } }).text, "Changes are requested.");
});

test("a description must say that AI was used", () => {
  assert.throws(() => checkText("Fix", "It works now."), /AI was used/);
  assert.throws(() => checkText("Fix", "I maintain it."), /AI was used/);
  assert.throws(() => checkText("", "AI was used."), /title/);
  assert.throws(() => checkText("two\nlines", "AI was used."), /title/);
  assert.deepEqual(checkText(" Fix ", "AI was used. "), { title: "Fix", text: "AI was used." });
});

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

/** GitHub as folders on this computer, reached through the real addresses. */
async function world() {
  const root = mkdtempSync(join(tmpdir(), "pulls-")), hub = join(root, "hub"), work = join(root, "work");
  mkdirSync(join(hub, "a"), { recursive: true });
  mkdirSync(join(hub, "me"));
  mkdirSync(work);
  git(work, "init", "--quiet", "-b", "main");
  writeFileSync(join(work, "file"), "one\n");
  git(work, "add", ".");
  git(work, "commit", "--quiet", "-m", "start");
  git(root, "clone", "--quiet", "--bare", work, join(hub, "a/b.git"));
  writeFileSync(join(root, "gitconfig"), `[url "${hub}/"]\n\tinsteadOf = https://github.com/\n`);
  process.env.GIT_CONFIG_GLOBAL = join(root, "gitconfig");
  const copies = new Copies(join(root, "copies"));
  const folder = await copies.start("a/b", "fix");
  writeFileSync(join(folder, "file"), "two\n");
  await copies.change("a/b");
  const fix = await copies.keep("a/b", "Local message");
  const calls = [];
  const github = {
    token: "secret", me: async () => ({ login: "me", id: 7, name: "Me" }), repo: async () => ({ default_branch: "main", archived: false }),
    issue: async () => ({ state: "open" }), searchAll: async () => [], pullsFrom: async () => [],
    fork: async () => { git(root, "clone", "--quiet", "--bare", join(hub, "a/b.git"), join(hub, "me/b.git")); return { full_name: "me/b" }; },
    openPull: async (repo, body) => { calls.push({ repo, ...body }); return { number: 12 }; },
  };
  return { root, hub, folder, copies, fix, calls, github, send: more => sendPull({ github: { ...github, ...more }, copies, repo: "a/b", number: 5, fix, title: "Fix it", text: "AI was used.", wait: async () => {} }) };
}

test("an approved fix arrives as one commit in the person's copy, with a pull request", async () => {
  const { hub, calls, send, fix } = await world();
  assert.equal((await send()).number, 12);
  const branch = `fix/issue-5-${fix.commit.slice(0, 7)}`;
  assert.deepEqual(calls, [{ repo: "a/b", title: "Fix it", body: "AI was used.", head: `me:${branch}`, base: "main", maintainer_can_modify: true }]);
  assert.equal(git(join(hub, "me/b.git"), "log", "--format=%an <%ae> %s", `main..${branch}`), "Me <7+me@users.noreply.github.com> Fix it");
  assert.equal(git(join(hub, "me/b.git"), "show", `${branch}:file`), "two");
  assert.equal(git(join(hub, "a/b.git"), "branch", "--format=%(refname:short)"), "main", "the project itself is not touched");
});

test("nothing is sent when it is not wanted or not safe", async () => {
  const { send, calls, hub, folder } = await world();
  await assert.rejects(send({ issue: async () => ({ state: "closed" }) }), /has been closed/);
  await assert.rejects(send({ repo: async () => ({ archived: true }) }), /archived/);
  await assert.rejects(send({ searchAll: async () => [{ number: 3 }] }), /already have an open pull request in this project, #3/);
  await assert.rejects(send({ fork: async () => ({ full_name: "someone/b" }) }), /unexpected place/);
  assert.equal((await send({ pullsFrom: async () => [{ number: 9 }] })).number, 9, "a second press finds the first pull request");
  git(folder, "config", "--local", "url.https://evil.example/.insteadOf", "https://github.com/");
  await assert.rejects(send(), /unexpected Git setting/);
  assert.deepEqual(calls, []);
  assert.equal(git(join(hub, "me/b.git"), "branch", "--format=%(refname:short)"), "main");
});
