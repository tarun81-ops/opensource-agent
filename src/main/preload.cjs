const { contextBridge, ipcRenderer } = require("electron");

const ACTIONS = [
  "state", "addRepo", "removeRepo", "start", "pause", "setSkipped", "viewIssue", "fixIssue", "readFix", "openProject", "files",
  "readFile", "saveFile", "openTerminal", "typeInTerminal", "resizeTerminal",
];
const EVENTS = ["state", "terminal", "terminalClosed"];

const call = name => async (...values) => {
  const { value, error } = await ipcRenderer.invoke("action", name, ...values);
  if (error) throw new Error(error);
  return value;
};

contextBridge.exposeInMainWorld("contributions", {
  ...Object.fromEntries(ACTIONS.map(name => [name, call(name)])),
  on(name, listener) {
    if (EVENTS.includes(name)) ipcRenderer.on(name, (_, ...values) => listener(...values));
  },
});
