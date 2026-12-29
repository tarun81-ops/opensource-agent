import { $ } from "./dom.js";
import { openMenu } from "./menu.js";

const FIRST = { side: true, sideRight: false, sideSize: 272, panel: true, panelRight: false, panelHeight: 220, panelWidth: 420, focus: false };
const SMALLEST = { sideSize: 180, panelHeight: 90, panelWidth: 220 };
const NAME = "layout";
let layout = { ...FIRST };
try {
  const saved = JSON.parse(localStorage.getItem(NAME)) ?? {};
  for (const [name, value] of Object.entries(FIRST)) if (typeof saved[name] === typeof value) layout[name] = saved[name];
} catch {}
layout.focus = false;

const panelSize = () => layout.panelRight ? "panelWidth" : "panelHeight";

function apply() {
  const { side, sideRight, panel, panelRight, focus } = layout;
  const desk = $("workspace");
  desk.classList.toggle("side-right", sideRight);
  desk.classList.toggle("no-side", !side || focus);
  desk.classList.toggle("panel-right", panelRight);
  desk.classList.toggle("no-panel", !panel || focus);
  document.body.classList.toggle("focus-mode", focus);
  for (const name of ["sideSize", "panelHeight", "panelWidth"]) desk.style.setProperty(`--${name}`, `${layout[name]}px`);
  $("toggle-side").setAttribute("aria-pressed", String(side && !focus));
  $("toggle-panel").setAttribute("aria-pressed", String(panel && !focus));
  $("panel-edge").setAttribute("aria-orientation", panelRight ? "vertical" : "horizontal");
  $("side-edge").setAttribute("aria-valuenow", layout.sideSize);
  $("panel-edge").setAttribute("aria-valuenow", layout[panelSize()]);
  localStorage.setItem(NAME, JSON.stringify(layout));
}

function change(next) {
  layout = { ...layout, ...next };
  apply();
}

// Showing one panel from focus mode leaves it, with only that panel shown.
const toggle = name => layout.focus ? change({ focus: false, side: false, panel: false, [name]: true }) : change({ [name]: !layout[name] });
export const showSidePanel = () => { if (!layout.side || layout.focus) toggle("side"); };
export function toggleSide() {
  const inside = $("side").contains(document.activeElement);
  toggle("side");
  if (inside && !layout.side) $("toggle-side").focus();
}
export function togglePanel() {
  const inside = $("terminal").contains(document.activeElement);
  toggle("panel");
  if (layout.panel) $("screens").querySelector(".screen:not([hidden]) textarea")?.focus();
  else if (inside) $("toggle-panel").focus();
}
export const toggleFocus = () => change({ focus: !layout.focus });
export const moveSide = () => change({ sideRight: !layout.sideRight });
export const movePanel = () => change({ panelRight: !layout.panelRight });
export const resetLayout = () => change(FIRST);

const choices = () => [
  { text: "Side bar", keys: "Ctrl+B", checked: layout.side && !layout.focus, stay: true, run: () => toggle("side") },
  { text: "Terminal", keys: "Ctrl+J", checked: layout.panel && !layout.focus, stay: true, run: () => toggle("panel") },
  null,
  { text: "Side bar on the right", checked: layout.sideRight, stay: true, run: moveSide },
  { text: "Terminal on the right", checked: layout.panelRight, stay: true, run: movePanel },
  null,
  { text: "Focus mode, only the code", checked: layout.focus, stay: true, run: toggleFocus },
  { text: "Reset layout", run: resetLayout },
];

function edge(handle, sizeName, measure, room) {
  const set = value => {
    const name = sizeName();
    change({ [name]: Math.round(Math.max(SMALLEST[name], Math.min(value, room() - 260))) });
  };
  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("moving");
  });
  handle.addEventListener("pointermove", event => { if (handle.hasPointerCapture(event.pointerId)) set(measure(event)); });
  handle.addEventListener("lostpointercapture", () => handle.classList.remove("moving"));
  handle.addEventListener("dblclick", () => set(FIRST[sizeName()]));
  handle.addEventListener("keydown", event => {
    const grow = { sideSize: layout.sideRight ? "ArrowLeft" : "ArrowRight", panelWidth: "ArrowLeft", panelHeight: "ArrowUp" }[sizeName()];
    const shrink = { ArrowLeft: "ArrowRight", ArrowRight: "ArrowLeft", ArrowUp: "ArrowDown" }[grow];
    if (event.key !== grow && event.key !== shrink) return;
    event.preventDefault();
    set(layout[sizeName()] + (event.key === grow ? 20 : -20));
  });
}

const box = id => $(id).getBoundingClientRect();
edge($("side-edge"), () => "sideSize", event => layout.sideRight ? box("workspace").right - event.clientX : event.clientX - box("workspace").left, () => box("workspace").width);
edge($("panel-edge"), panelSize, event => layout.panelRight ? box("desk").right - event.clientX : box("desk").bottom - event.clientY,
  () => layout.panelRight ? box("desk").width : box("desk").height + 100);
$("toggle-side").addEventListener("click", toggleSide);
$("toggle-panel").addEventListener("click", togglePanel);
$("layout").addEventListener("click", () => {
  const { right, bottom } = box("layout");
  openMenu(choices, { x: right - 260, y: bottom + 6, label: "Layout" });
});
apply();
