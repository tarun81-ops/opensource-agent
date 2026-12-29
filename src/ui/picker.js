import { $, make } from "./dom.js";

const SHOWN = 50;
let find = () => [];

function draw() {
  const words = $("query").value.toLowerCase().split(/\s+/).filter(Boolean);
  const found = find(words).slice(0, SHOWN);
  $("matches").replaceChildren(...found.map(({ text, note, run }) => make("li", {}, make("button", {
    type: "button", onclick: () => { $("finder").close(); run(); },
  }, make("span", {}, text), note && make("span", { className: "quiet" }, note)))));
  if (!found.length) $("matches").append(make("li", {}, make("p", { className: "quiet" }, "Nothing matches")));
}

/** Opens the search box. The search gets the typed words and returns { text, note, run } in order. */
export function pick(label, search) {
  find = search;
  $("query").setAttribute("aria-label", label);
  $("query").placeholder = label;
  $("query").value = "";
  draw();
  if (!$("finder").open) $("finder").showModal();
}

$("query").addEventListener("input", draw);
$("query").addEventListener("keydown", event => {
  if (event.key === "Enter") {
    // Otherwise the same key press also activates whatever gets the focus back.
    event.preventDefault();
    $("matches").querySelector("button")?.click();
  }
  if (event.key === "ArrowDown") { event.preventDefault(); $("matches").querySelector("button")?.focus(); }
});
$("matches").addEventListener("keydown", event => {
  const move = { ArrowDown: "nextElementSibling", ArrowUp: "previousElementSibling" }[event.key];
  if (!move) return;
  event.preventDefault();
  (event.target.closest("li")[move]?.querySelector("button") ?? (move === "previousElementSibling" ? $("query") : event.target)).focus();
});
$("finder").addEventListener("click", event => { if (event.target === $("finder")) $("finder").close(); });
