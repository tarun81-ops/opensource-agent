import { $, make } from "./dom.js";

let back = null;

/** Items are { text, keys, run, checked, stay } or null for a line. Pass a function to have them redrawn after each choice that stays. */
export function openMenu(items, { x, y, label }) {
  const menu = $("menu");
  const read = typeof items === "function" ? items : () => items;
  const draw = at => {
    menu.replaceChildren(...read().map(item => item ? make("button", {
      type: "button", tabIndex: -1,
      attributes: { role: item.checked === undefined ? "menuitem" : "menuitemcheckbox", ...(item.checked !== undefined && { "aria-checked": String(item.checked) }) },
      onclick: () => {
        const index = [...menu.querySelectorAll("button")].indexOf(document.activeElement);
        if (!item.stay) menu.hidePopover();
        item.run();
        if (item.stay) draw(Math.max(0, index));
      },
    }, make("span", {}, item.text), item.keys && make("kbd", {}, item.keys)) : make("hr")));
    menu.querySelectorAll("button")[at]?.focus();
  };
  if (menu.matches(":popover-open")) menu.hidePopover();
  back = document.activeElement;
  menu.setAttribute("aria-label", label);
  menu.style.left = menu.style.top = "0";
  menu.showPopover();
  draw(0);
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
}

$("menu").addEventListener("keydown", event => {
  const all = [...$("menu").querySelectorAll("button")];
  const at = all.indexOf(document.activeElement);
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
  if (event.key === "Tab") $("menu").hidePopover();
  if (next === undefined) return;
  event.preventDefault();
  all.at(next % all.length).focus();
});
$("menu").addEventListener("beforetoggle", event => {
  if (event.newState === "closed" && $("menu").contains(document.activeElement)) back?.focus();
});
