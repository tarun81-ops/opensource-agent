export const api = window.contributions;
export const $ = id => document.getElementById(id);

export function make(tag, props = {}, ...children) {
  const { attributes = {}, key, ...rest } = props;
  const element = Object.assign(document.createElement(tag), rest);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (key) element.dataset.key = key;
  element.append(...children.filter(child => child !== null && child !== undefined && child !== false));
  return element;
}

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.append(document.createElementNS("http://www.w3.org/2000/svg", "use"));
  svg.firstChild.setAttribute("href", `#i-${name}`);
  return svg;
}

export const button = (text, onclick, className = "outline", props = {}) => make("button", { type: "button", className, onclick, key: text, ...props }, text);
export const tag = (text, kind = "") => make("span", { className: `tag ${kind}` }, text);

export function row({ title, detail, key }, ...ends) {
  return make("li", {}, make("div", { className: "words" }, make("strong", {}, title), make("span", { className: "quiet" }, detail)), ...ends.filter(Boolean).map(end => {
    if (key && end?.dataset?.key) end.dataset.key = `${end.dataset.key} ${key}`;
    return end;
  }));
}
export const sheet = (...rows) => make("ul", { className: "sheet" }, ...rows);

/** Replaces what is shown without losing the keyboard's place. */
export function redraw(place, ...children) {
  const active = document.activeElement;
  const focused = place.contains(active) && active.dataset.key;
  place.replaceChildren(...children.filter(Boolean));
  const again = focused && place.querySelector(`[data-key="${CSS.escape(focused)}"]`);
  if (!again) return;
  again.focus();
  if (active.tagName === "TEXTAREA") again.setSelectionRange(active.selectionStart, active.selectionEnd);
}

export function tell(text, isError = false) {
  $("message").textContent = $("message").title = text;
  $("message").classList.toggle("error", isError);
}

export async function attempt(work) {
  try {
    return await work();
  } catch (error) {
    tell(error.message, true);
  }
}

export async function copy(button, text) {
  await navigator.clipboard.writeText(text);
  button.textContent = "Copied";
}

/** Runs a form's work, with its error next to it and no second press while it runs. */
export function onSubmit(form, work) {
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const send = form.querySelector("[type=submit]");
    const error = form.querySelector(".error");
    error.textContent = "";
    send.disabled = true;
    try {
      await work();
    } catch (problem) {
      error.textContent = problem.message;
      form.querySelector("input")?.focus();
    } finally {
      send.disabled = false;
    }
  });
}
