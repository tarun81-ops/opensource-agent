import assert from "node:assert/strict";
import test from "node:test";
import { checkKey, cost, environment, models } from "../src/main/openrouter.js";

const reply = (data, status = 200) => async () => new Response(JSON.stringify({ data }), { status });
const KEY = `sk-or-v1-${"a".repeat(40)}`;

test("a key is asked about before it is saved, and only normal keys are taken", async () => {
  let sent;
  assert.equal(await checkKey(async (url, options) => { sent = [url, options.headers.Authorization]; return reply({ label: "x" })(); }, ` ${KEY}\n`), KEY);
  assert.deepEqual(sent, ["https://openrouter.ai/api/v1/key", `Bearer ${KEY}`]);
  await assert.rejects(checkKey(reply({}), "sk-ant-something-else-entirely"), /not an OpenRouter key/);
  await assert.rejects(checkKey(reply({}, 401), KEY), /does not accept this key/);
  await assert.rejects(checkKey(reply({ is_management_key: true }), KEY), /management key/);
});

test("only models that can do the work are offered", async () => {
  const model = (id, more) => ({ id, name: id, context_length: 200_000, supported_parameters: ["tools"], endpoints: ["/api/v1/messages"], is_open_weight: true, pricing: { prompt: "0.000001", completion: "0.000002" }, ...more });
  const found = await models(reply([model("a/good:free"), model("a/small", { context_length: 8000 }), model("a/no-tools", { supported_parameters: [] }),
    model("a/slow:batch"), model("a/other", { endpoints: ["/api/v1/chat/completions"] }), model("--settings=/evil")]));
  assert.deepEqual(found.map(({ id }) => id), ["a/good:free"]);
  assert.deepEqual([found[0].open, found[0].input, found[0].cached], [true, 0.000001, 0.000001]);
});

test("Claude Code is pointed away from the person's own login", () => {
  const env = environment(KEY, "a/b", "/apart");
  assert.equal(env.ANTHROPIC_BASE_URL, "https://openrouter.ai/api");
  assert.deepEqual([env.ANTHROPIC_AUTH_TOKEN, env.ANTHROPIC_API_KEY, env.CLAUDE_CONFIG_DIR, env.ANTHROPIC_DEFAULT_HAIKU_MODEL], [KEY, "", "/apart", "a/b"]);
});

test("the cost follows the chosen model's prices", () => {
  assert.equal(cost({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 1 }, { input: 2, output: 4, cached: 1, stored: 3 }), 143);
});
