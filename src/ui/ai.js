import { $, api, attempt, onSubmit, tell } from "./dom.js";
import { pick } from "./picker.js";

let chosen, offered, ai;
const million = value => `$${(value * 1e6).toFixed(2)}`;
const price = ({ input, output }) => input || output ? `${million(input)} in, ${million(output)} out per million tokens` : "free";
const about = model => `${model.open ? "open source, " : ""}${price(model)}`;

function show() {
  const through = ai.use === "openrouter" || $("use-openrouter").checked;
  $("router").hidden = !through;
  $("key-state").textContent = ai.hasKey ? "A key is saved. Paste another one to replace it." : "It is saved encrypted on this computer and sent only to OpenRouter.";
  $("router-key").required = !ai.hasKey;
  $("forget-key").hidden = !ai.hasKey;
  $("model").textContent = chosen ? chosen.name : "Choose a model";
  $("model-price").textContent = chosen ? about(chosen) : "Open source models and free ones are marked in the list.";
}

export function drawAi(next, fresh) {
  const changed = ai && ai.use !== next.use;
  ai = next;
  if (fresh || changed || !chosen) {
    chosen = ai.model ?? chosen;
    $(ai.use === "openrouter" ? "use-openrouter" : "use-claude").checked = true;
  }
  show();
}

export function setUpAi() {
  $("use-openrouter").addEventListener("change", show);
  $("use-claude").addEventListener("change", () => attempt(async () => {
    await api.setAi({ use: "claude" });
    tell("Fixes use your Claude login");
  }));
  $("get-key").addEventListener("click", () => attempt(() => api.viewSite("key")));
  $("forget-key").addEventListener("click", () => attempt(async () => {
    await api.forgetKey();
    tell("The key was removed. Fixes use your Claude login.");
  }));
  $("model").addEventListener("click", () => attempt(async () => {
    $("model").disabled = true;
    try {
      offered ??= await api.models();
    } finally {
      $("model").disabled = false;
    }
    const all = offered.map(model => ({ text: model.name, note: about(model), run: () => { chosen = model; show(); $("model").focus(); }, words: `${model.name} ${model.id} ${about(model)}`.toLowerCase() }));
    pick("Model, or words such as free or open", words => all.filter(model => words.every(word => model.words.includes(word))));
  }));
  onSubmit($("router"), async () => {
    if (!chosen) throw new Error("Choose a model first");
    await api.setAi({ use: "openrouter", key: $("router-key").value, model: chosen.id });
    $("router-key").value = "";
    tell(`The key works. Fixes use ${chosen.name} from now on.`);
  });
}
