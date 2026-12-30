import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/main/store.js";
import { monthStart, record, summary } from "../src/main/usage.js";

const fix = (id, at, values = {}) => ({ id, kind: "fix", repo: "a/b", number: 1, title: id, at, tokens: 100, cost: 0.1, time: 1000, steps: 5, limit: 20, result: "stuck", ...values });

test("runs of one issue are added up, and the last result counts", () => {
  let records = record([], fix("one", 10));
  records = record(records, fix("one", 20, { result: "fixed", tokens: 300 }));
  records = record(records, fix("two", 30));
  records = record(records, { kind: "rate", at: 40, tokens: 50, cost: 0.01 });
  records = record(records, { kind: "rate", at: 50, tokens: 60, cost: 0.01 });
  const { rows, tokens, fixes } = summary(records);
  assert.deepEqual(rows.map(row => [row.id, row.tokens, row.runs, row.steps, row.limit]), [["one", 400, 2, 10, 40], ["", 110, 2, 0, 0], ["two", 100, 1, 5, 20]]);
  assert.deepEqual([tokens, fixes], [610, 1]);
});

test("only the chosen time counts, and runs without tokens are left out", () => {
  const records = record(record([], fix("old", 10)), fix("new", 100));
  assert.deepEqual(summary(records, 50).rows.map(row => row.id), ["new"]);
  assert.equal(record(records, fix("none", 200, { tokens: 0 })), records);
  assert.equal(monthStart(new Date(2026, 11, 30, 9)), new Date(2026, 11, 1).getTime());
});

test("usage stays after the project is removed and the app is opened again", () => {
  const dir = mkdtempSync(join(tmpdir(), "usage-")), key = Buffer.alloc(32, 7);
  const store = new Store(dir, key);
  store.addRepo("a/b");
  store.addUsage(fix("one", 10));
  store.removeRepo("a/b");
  assert.equal(new Store(dir, key).usage[0].tokens, 100);
});
