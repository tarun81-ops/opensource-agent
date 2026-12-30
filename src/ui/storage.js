import { $, api, attempt, row, tell } from "./dom.js";

const gigabytes = size => size < 1e8 ? "Under 0.1 GB" : `${(size / 1e9).toFixed(1)} GB`;
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const deleted = count => `Deleted ${count} saved ${count === 1 ? "setup" : "setups"}`;
let latest;

export async function drawStorage() {
  const mine = latest = {};
  $("setups-total").textContent = "Measuring how much space they take";
  $("delete-setups").disabled = true;
  let setups = [], problem;
  try {
    setups = await api.setups();
  } catch (error) {
    problem = error.message;
  }
  if (mine !== latest) return;
  $("setups-total").textContent = problem ?? (setups.length ? `${gigabytes(setups.reduce((sum, { size }) => sum + size, 0))} used in Docker` : "Nothing is saved yet");
  $("delete-setups").disabled = !setups.length;
  $("setups").replaceChildren(...setups.map(({ key, name, size, used }) =>
    row({ key, title: name || "An earlier project", detail: `Last used ${day.format(used)}` }, gigabytes(size))));
  $("setups").hidden = !setups.length;
}

export function setUpStorage() {
  $("setup-limit").addEventListener("change", () => attempt(async () => {
    const limit = Number($("setup-limit").value);
    const count = await api.setSetting("setupLimit", limit);
    tell(count ? `${deleted(count)} to stay under ${limit} GB` : `The limit is ${limit} GB`);
    await drawStorage();
  }));
  $("delete-setups").addEventListener("click", () => attempt(async () => {
    $("delete-setups").disabled = true;
    try {
      tell(`${deleted(await api.deleteSetups())}. The next fix installs what it needs again.`);
    } finally {
      await drawStorage();
    }
  }));
}
