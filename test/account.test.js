import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Account } from "../src/main/account.js";
import { open, seal } from "../src/main/crypto.js";

const folder = () => mkdtempSync(join(tmpdir(), "account-"));
const PASSWORD = "a long sentence I know";

test("registering, then signing in after a restart, gives the same key", async () => {
  const dir = folder();
  const account = new Account(dir);
  assert.equal(account.name, null);
  const { key, code } = await account.register(" Ada ", PASSWORD);
  assert.equal(key.length, 32);
  assert.match(code, /^([A-Z2-9]{4}-){5}[A-Z2-9]{4}$/);
  const again = new Account(dir);
  assert.equal(again.name, "Ada");
  assert.deepEqual(await again.signIn(PASSWORD), key);
  await assert.rejects(again.signIn(`${PASSWORD}!`), /not right/);
});

test("the file holds neither the password, the code nor the key, and only its owner can read it", async () => {
  const dir = folder();
  const { key, code } = await new Account(dir).register("Ada", PASSWORD);
  assert.deepEqual(readdirSync(dir), ["account.json"]);
  const saved = readFileSync(join(dir, "account.json"), "utf8");
  for (const secret of [PASSWORD, code, code.replaceAll("-", ""), key.toString("base64"), key.toString("hex")]) assert.ok(!saved.includes(secret));
  if (process.platform !== "win32") assert.equal(statSync(join(dir, "account.json")).mode & 0o777, 0o600);
});

test("weak or missing details are refused", async () => {
  const account = new Account(folder());
  await assert.rejects(account.register("Ada", "short"), /12 characters/);
  await assert.rejects(account.register("Ada", "aaaaaaaaaaaaaaaa"), /easy to guess/);
  await assert.rejects(account.register("  ", PASSWORD), /name/);
  await assert.rejects(account.register("Ada", { length: 20 }), /12 characters/);
  await assert.rejects(account.register("Ada", "x".repeat(2000)), /too long/);
  assert.equal(account.name, null);
});

test("a second account cannot replace the first", async () => {
  const account = new Account(folder());
  await account.register("Ada", PASSWORD);
  await assert.rejects(account.register("Eve", PASSWORD), /already/);
  assert.equal(account.name, "Ada");
});

test("two registrations at the same moment leave one account", async () => {
  const dir = folder();
  const account = new Account(dir);
  const results = await Promise.allSettled([account.register("Ada", PASSWORD), account.register("Eve", PASSWORD)]);
  assert.deepEqual(results.map(result => result.status), ["fulfilled", "rejected"]);
  assert.deepEqual(await new Account(dir).signIn(PASSWORD), results[0].value.key);
});

test("the recovery code sets a new password, however it is typed", async () => {
  const dir = folder();
  const account = new Account(dir);
  const { key, code } = await account.register("Ada", PASSWORD);
  await assert.rejects(account.recover("AAAA-AAAA-AAAA-AAAA-AAAA-AAAA", "another long one"), /not right/);
  await assert.rejects(account.recover(code, "short"), /12 characters/);
  assert.deepEqual(await account.recover(code.toLowerCase().replaceAll("-", " "), "another long one"), key);
  await assert.rejects(new Account(dir).signIn(PASSWORD), /not right/);
  assert.deepEqual(await new Account(dir).signIn("another long one"), key);
});

test("changing the password or the code needs the current password", async () => {
  const account = new Account(folder());
  const { key, code } = await account.register("Ada", PASSWORD);
  await assert.rejects(account.changePassword("wrong password", "another long one"), /not right/);
  await account.changePassword(PASSWORD, "another long one");
  assert.deepEqual(await account.signIn("another long one"), key);
  await assert.rejects(account.newCode(PASSWORD), /not right/);
  const next = await account.newCode("another long one");
  await assert.rejects(account.recover(code, PASSWORD), /not right/);
  assert.deepEqual(await account.recover(next, PASSWORD), key);
});

test("repeated wrong tries have to wait, even with the right password", async () => {
  let now = 0;
  const account = new Account(folder(), { now: () => now });
  await account.register("Ada", PASSWORD);
  for (let count = 0; count < 5; count++) await assert.rejects(account.signIn("wrong password"), /not right/);
  await assert.rejects(account.signIn(PASSWORD), /Wait 30 seconds/);
  await assert.rejects(account.recover("AAAA", PASSWORD), /Wait 30 seconds/);
  now = 31_000;
  await account.signIn(PASSWORD);
  await assert.rejects(account.signIn("wrong password"), /not right/);
});

test("many tries sent at once are still counted one by one", async () => {
  const account = new Account(folder(), { now: () => 0 });
  await account.register("Ada", PASSWORD);
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => account.signIn("wrong password")));
  assert.equal(results.filter(result => /Wait/.test(result.reason.message)).length, 3);
});

test("a damaged account file is reported, never treated as a new start", () => {
  const dir = folder();
  writeFileSync(join(dir, "account.json"), "{broken");
  assert.throws(() => new Account(dir), /damaged/);
  assert.deepEqual(readdirSync(dir), ["account.json"]);
});

test("sealed data opens only with its key and purpose, and shows any change", () => {
  const key = Buffer.alloc(32, 1);
  const sealed = seal(key, "data", Buffer.from("hello"));
  assert.equal(open(key, "data", sealed).toString(), "hello");
  assert.throws(() => open(Buffer.alloc(32, 2), "data", sealed));
  assert.throws(() => open(key, "other", sealed));
  sealed[sealed.length - 1] ^= 1;
  assert.throws(() => open(key, "data", sealed));
  assert.notDeepEqual(seal(key, "data", Buffer.from("hello")), seal(key, "data", Buffer.from("hello")));
});
