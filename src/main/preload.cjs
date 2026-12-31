const { contextBridge, ipcRenderer } = require("electron");

const ACTIONS = [
  "state", "addRepo", "removeRepo", "start", "pause", "pauseFix", "setSkipped", "viewIssue", "fixIssue", "openProject", "files",
  "readFile", "saveFile", "createEntry", "renameEntry", "trashEntry", "showEntry", "openTerminal", "typeInTerminal", "resizeTerminal", "search", "fixParts", "keepParts", "discardFix", "redoFix", "checkPulls",
  "account", "register", "signIn", "recover", "startAgain", "lock", "setSetting", "changePassword", "newCode", "toolStatus",
  "pulls", "sendFix", "viewPull", "usage", "models", "setAi", "forgetKey", "viewSite", "setups", "deleteSetups",
  "chat", "askClaude", "stopChat", "clearChat",
];
const EVENTS = ["state", "live", "chat", "terminal", "terminalClosed", "locking", "locked"];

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
