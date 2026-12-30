import test from "node:test";
import assert from "node:assert/strict";
import { plain, readEvent, Spending, Trail } from "../src/main/trail.js";

const said = (id, content, usage) => ({ type: "assistant", message: { id, content, usage } });
const uses = (name, input) => ({ type: "tool_use", name, input });

test("what Claude does is told in short, with paths inside the project", () => {
  const event = said("m", [{ type: "text", text: " The sign is wrong. " }, uses("Read", { file_path: "/copy/src/calc.py" }), uses("Grep", { pattern: "def add" }), uses("Edit", { file_path: "/copy/src/calc.py", new_string: "secret" }), uses("StructuredOutput", { solved: true })]);
  assert.deepEqual(readEvent(event, "/copy"), [
    { kind: "note", text: "The sign is wrong." }, { kind: "read", text: "src/calc.py" }, { kind: "search", text: "def add" }, { kind: "edit", text: "src/calc.py" }]);
  for (const other of [null, { type: "user" }, { type: "assistant", message: {} }, { type: "result" }]) assert.deepEqual(readEvent(other, "/copy"), []);
});

test("tokens are counted once for each message, and the final count wins", () => {
  const spending = new Spending();
  const usage = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 9000, output_tokens: 5 };
  spending.add(said("a", [], usage));
  spending.add(said("a", [], usage));
  spending.add(said("b", [], usage));
  assert.deepEqual(spending.total, { tokens: 230, cost: 0 });
  spending.add({ type: "result", usage: { input_tokens: 20, output_tokens: 300 }, total_cost_usd: 0.25 });
  spending.add(said("c", [], usage));
  assert.deepEqual(spending.total, { tokens: 435, cost: 0.25 });
});

test("time is added up for each stage, also when a stage comes back", () => {
  let time = 1000;
  const trail = new Trail("a/b#1", () => {}, () => time);
  trail.step(0, "Getting a fresh copy");
  time += 5000;
  trail.step(1, "Writing");
  time += 2000;
  trail.step(2, "Testing");
  trail.print("FAILED");
  assert.equal(trail.snapshot().output, "FAILED");
  time += 1000;
  trail.step(1, "Correcting");
  time += 4000;
  const { stages, entries, output, ...kept } = trail.end();
  assert.deepEqual(stages, [{ spent: 5000 }, { spent: 6000 }, { spent: 1000 }]);
  assert.deepEqual(entries.map(({ at, text }) => [at, text]), [[0, "Getting a fresh copy"], [5000, "Writing"], [7000, "Testing"], [8000, "Correcting"]]);
  assert.equal(output, undefined);
  assert.equal(kept.time, 12000);
});

test("a very long run keeps its first and latest entries", () => {
  const trail = new Trail("x", () => {});
  trail.step(0, "first");
  for (let index = 0; index < 900; index++) trail.claude(said(String(index), [uses("Read", { file_path: `f${index}` })]));
  const { entries } = trail.end();
  assert.equal(entries.length, 300);
  assert.equal(entries[0].text, "first");
  assert.equal(entries.at(-1).text, "f899");
});

test("output is shown without colours or overwritten lines", () => {
  assert.equal(plain("\x1b[32mok\x1b[0m one\r\n10%\r50%\r100%\ndone\r"), "ok one\n100%\ndone\r");
});

test("it is always known what Claude is doing and how long nothing was heard", () => {
  let time = 0;
  const trail = new Trail("a/b#1", () => {}, () => time);
  trail.step(1, "Writing");
  time = 4000;
  trail.claude({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "thinking" } } });
  time = 19_000;
  assert.deepEqual([trail.snapshot().doing, trail.snapshot().quiet], ["Claude is thinking", 15_000]);
  trail.step(2, "Testing");
  assert.deepEqual([trail.snapshot().doing, trail.snapshot().quiet], ["", 0]);
  assert.ok(!("quiet" in trail.end()));
});
