const HOST = "https://openrouter.ai/api";
const KEY = /^sk-or-[\w-]{20,200}$/;
const MODEL = /^[\w~][\w.-]*\/[\w.-]+(:[\w-]+)?$/;
const MIN_CONTEXT = 100_000;

async function get(fetch, path, key) {
  const response = await fetch(`${HOST}/v1/${path}`, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(20_000), redirect: "error" });
  if (response.status === 401) throw new Error("OpenRouter does not accept this key");
  if (!response.ok) throw new Error(`OpenRouter answered with error ${response.status}`);
  return (await response.json()).data;
}

/** Asks OpenRouter whether the key works, before it is saved. */
export async function checkKey(fetch, text) {
  const key = String(text).trim();
  if (!KEY.test(key)) throw new Error("That is not an OpenRouter key. It starts with sk-or-");
  const found = await get(fetch, "key", key);
  if (found?.is_management_key) throw new Error("This is a management key, which cannot use models. Make a normal key.");
  return key;
}

const price = value => Number(value) || 0;

/** Models that can do the work: they use tools, read long code, and answer in the format that Claude Code speaks. */
export async function models(fetch) {
  const found = await get(fetch, "models?supported_parameters=tools&sort=top-weekly");
  return found.filter(({ id, context_length: context, endpoints, supported_parameters: can = [] }) =>
    MODEL.test(id) && !id.endsWith(":batch") && context >= MIN_CONTEXT && can.includes("tools") && (!endpoints || endpoints.includes("/api/v1/messages")))
    .map(({ id, name, context_length, is_open_weight, pricing = {} }) => ({
      id, name: String(name).slice(0, 100), context: context_length, open: is_open_weight === true,
      input: price(pricing.prompt), output: price(pricing.completion), cached: price(pricing.input_cache_read ?? pricing.prompt), stored: price(pricing.input_cache_write ?? pricing.prompt),
    }));
}

/** Points Claude Code at OpenRouter. The separate folder keeps the person's Claude login out of it. */
export function environment(key, model, folder) {
  return {
    ANTHROPIC_BASE_URL: HOST, ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_API_KEY: "", CLAUDE_CONFIG_DIR: folder,
    ...Object.fromEntries(["OPUS", "SONNET", "HAIKU", "FABLE"].map(size => [`ANTHROPIC_DEFAULT_${size}_MODEL`, model])),
    CLAUDE_CODE_SUBAGENT_MODEL: model, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
}

/** Claude Code does not know what other models cost. */
export const cost = (usage, { input, output, cached, stored }) =>
  (usage.input_tokens || 0) * input + (usage.output_tokens || 0) * output + (usage.cache_read_input_tokens || 0) * cached + (usage.cache_creation_input_tokens || 0) * stored;
