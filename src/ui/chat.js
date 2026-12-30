import { $, api, attempt, button, coded, make } from "./dom.js";
import { enter } from "./motion.js";

const NAMES = { person: "You", claude: "Claude", app: "" };
const chats = new Map(), drafts = new Map();
let repo = "", repos = [], look = () => undefined, drawn = "";

/** Turns code between backticks into code. Everything stays text, because an answer can hold words from strangers. */
function written(text) {
  return text.split(/^```.*$/m).flatMap((piece, index) => {
    if (index % 2) return [make("pre", { tabIndex: 0 }, piece.replace(/^\n|\n$/g, ""))];
    return piece.trim() ? [make("p", {}, ...coded(piece.trim()))] : [];
  });
}

const bubble = ({ from, text }) => make("li", { className: from }, NAMES[from] && make("strong", {}, NAMES[from]), ...written(text));

function draw() {
  const { messages, busy, doing } = chats.get(repo) ?? { messages: [], busy: false, doing: "" };
  const list = $("chat-list"), follow = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  // Only new messages are added, so that what is being read or selected stays as it is.
  const key = message => `${message.at} ${message.from}`;
  const same = drawn === repo && list.children.length <= messages.length && [...list.children].every((item, index) => item.dataset.key === key(messages[index]));
  const known = same ? list.children.length : 0;
  const fresh = messages.slice(known).map(message => {
    const item = bubble(message);
    item.dataset.key = key(message);
    return item;
  });
  if (same) list.append(...fresh);
  else list.replaceChildren(...fresh);
  if (same) enter(fresh);
  if (!same || follow || fresh.length) list.scrollTop = list.scrollHeight;
  drawn = repo;
  $("chat-empty").hidden = messages.length > 0;
  $("chat-empty").textContent = repo ? `Ask Claude about ${repo}: its code, its issues, or how the fix is going.` : "Add a project first, then ask Claude about it.";
  if (!busy) $("chat-doing").replaceChildren();
  else if (!$("chat-doing").firstChild) $("chat-doing").append(make("span", { className: "typing", attributes: { "aria-hidden": "true" } }, make("i"), make("i"), make("i")), doing);
  else $("chat-doing").lastChild.data = doing;
  $("chat-send").hidden = busy;
  $("chat-send").disabled = !repo;
  $("chat-stop").hidden = !busy;
  $("chat-clear").hidden = busy || !messages.length;
  $("chat-ideas").replaceChildren(...repo && !messages.length ? ["How is the fix going?", "Which issue should I start with, and why?", "Explain how this project is built"].map(text => button(text, () => ask(text), "outline")) : []);
}

async function load() {
  const wanted = repo;
  if (wanted) {
    const state = await attempt(() => api.chat(wanted));
    if (state) chats.set(wanted, state);
  }
  if (wanted === repo) draw();
}

const ask = text => attempt(async () => {
  await api.askClaude(repo, text, look(repo));
  return true;
});

/** The chat follows the project that is worked on. Each project has its own conversation. */
export function chatAbout(next) {
  if (!repos.includes(next) || next === repo) return;
  drafts.set(repo, $("chat-text").value);
  repo = next;
  $("chat-text").value = drafts.get(repo) ?? "";
  $("chat-repo").value = repo;
  if (!$("chat").hidden) load();
}

export function setChatRepos(names) {
  if (String(names) === String(repos)) return;
  repos = names;
  for (const known of [...chats.keys()]) if (!names.includes(known)) chats.delete(known);
  $("chat-repo").replaceChildren(...names.map(name => make("option", { value: name }, name)));
  if (names.includes(repo)) $("chat-repo").value = repo;
  else {
    repo = "";
    $("chat-text").value = "";
    if (names.length) chatAbout(names[0]);
    else draw();
  }
}

export function showChat(open = $("chat").hidden) {
  const inside = $("chat").contains(document.activeElement);
  $("chat").hidden = !open;
  $("app").classList.toggle("chatting", open);
  $("show-chat").setAttribute("aria-pressed", String(open));
  if (open) {
    load();
    $("chat-text").focus({ preventScroll: true });
  } else if (inside) $("show-chat").focus();
}

/** Nothing of a conversation stays in the window while the app is locked. */
export function forgetChats() {
  chats.clear();
  drafts.clear();
  drawn = "";
  $("chat-text").value = "";
  $("chat-list").replaceChildren();
}
export const reloadChat = () => { if (!$("chat").hidden) load(); };

export function setUpChat(view) {
  look = view;
  $("show-chat").addEventListener("click", () => showChat());
  $("chat-close").addEventListener("click", () => showChat(false));
  $("chat-repo").addEventListener("change", () => chatAbout($("chat-repo").value));
  $("chat-stop").addEventListener("click", () => attempt(() => api.stopChat(repo)));
  $("chat-clear").addEventListener("click", () => { if (confirm(`Delete the conversation about ${repo}?`)) attempt(() => api.clearChat(repo)); });
  $("chat-form").addEventListener("submit", async event => {
    event.preventDefault();
    const text = $("chat-text").value, about = repo;
    if (!text.trim() || chats.get(repo)?.busy || !await ask(text)) return;
    drafts.delete(about);
    if (about === repo) $("chat-text").value = "";
  });
  $("chat-text").addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    $("chat-form").requestSubmit();
  });
  api.on("chat", state => {
    chats.set(state.repo, state);
    if (state.repo === repo && !$("chat").hidden) draw();
  });
}
