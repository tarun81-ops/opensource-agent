const NAME = "theme";
const system = matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set();
export let theme = ["dark", "light", "system"].find(name => name === localStorage.getItem(NAME)) ?? "dark";

export const isDark = () => theme === "system" ? system.matches : theme === "dark";
const apply = () => {
  document.documentElement.style.colorScheme = isDark() ? "dark" : "light";
  for (const listener of listeners) listener();
};

export function setTheme(next) {
  theme = next;
  localStorage.setItem(NAME, next);
  apply();
}
export const onTheme = listener => listeners.add(listener);

system.addEventListener("change", apply);
apply();
