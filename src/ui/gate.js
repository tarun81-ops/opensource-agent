import { $, api, copy, onSubmit } from "./dom.js";

const PAGES = ["register", "code", "sign-in", "recover"];

function show(page) {
  for (const id of PAGES) $(id).hidden = id !== page;
  for (const input of $("gate").querySelectorAll("input")) if (input.type !== "checkbox") input.value = "";
  for (const error of $("gate").querySelectorAll(".error")) error.textContent = "";
  $("again").textContent = "Start again";
  $("gate").hidden = false;
  $("app").hidden = true;
  $(page).querySelector("input")?.focus();
}

const samePassword = (first, second) => {
  if ($(first).value !== $(second).value) throw new Error("The two passwords are not the same");
  return $(first).value;
};

/** Shows the right first page, and calls enter each time the person gets in. */
export async function openGate(enter) {
  const goIn = async () => {
    await enter();
    show("sign-in");
    $("gate").hidden = true;
    $("app").hidden = false;
  };

  onSubmit($("register"), async () => {
    const code = await api.register($("new-name").value, samePassword("new-password", "new-password-again"));
    $("hello").textContent = `Welcome back, ${$("new-name").value.trim()}`;
    show("code");
    $("the-code").textContent = code;
    $("saved").checked = false;
    $("continue").disabled = true;
    $("copy-code").textContent = "Copy code";
  });
  $("copy-code").addEventListener("click", () => copy($("copy-code"), $("the-code").textContent));
  $("saved").addEventListener("change", () => { $("continue").disabled = !$("saved").checked; });
  onSubmit($("code"), async () => {
    await goIn();
    $("the-code").textContent = "";
  });
  onSubmit($("sign-in"), async () => {
    await api.signIn($("password").value);
    await goIn();
  });
  onSubmit($("recover"), async () => {
    await api.recover($("recovery-code").value, samePassword("reset-password", "reset-password-again"));
    await goIn();
  });
  $("forgot").addEventListener("click", () => show("recover"));
  $("back").addEventListener("click", () => show("sign-in"));
  $("again").addEventListener("click", async () => {
    if ($("again").textContent === "Start again") $("again").textContent = "Yes, clear everything and start again";
    else await api.startAgain();
  });

  const { name, locked } = await api.account();
  if (name) $("hello").textContent = `Welcome back, ${name}`;
  show(name ? "sign-in" : "register");
  if (!locked) await goIn();
}

export function closeGate() {
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
  if ($("menu").matches(":popover-open")) $("menu").hidePopover();
  $("the-code").textContent = "";
  show("sign-in");
}
