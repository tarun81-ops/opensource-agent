import pty from "node-pty";
import { findProgram } from "./programs.js";

const size = (value, fallback) => Number.isInteger(value) && value > 1 && value < 1000 ? value : fallback;

export class Terminals {
  #open = new Map();

  constructor(onText, onClose) {
    this.onText = onText;
    this.onClose = onClose;
  }

  open(key, cwd, columns, rows) {
    if (this.#open.has(key)) return;
    const windows = process.platform === "win32";
    const program = windows ? findProgram("powershell") : process.env.SHELL || "/bin/sh";
    const terminal = pty.spawn(program, windows ? [] : ["-l"], {
      name: "xterm-256color", cwd, cols: size(columns, 80), rows: size(rows, 12), env: process.env,
    });
    this.#open.set(key, terminal);
    terminal.onData(text => this.onText(key, text));
    terminal.onExit(() => {
      if (this.#open.get(key) !== terminal) return;
      this.#open.delete(key);
      this.onClose(key);
    });
  }

  type(key, text) {
    if (typeof text === "string") this.#open.get(key)?.write(text);
  }

  resize(key, columns, rows) {
    this.#open.get(key)?.resize(size(columns, 80), size(rows, 12));
  }

  close(key) {
    const terminal = this.#open.get(key);
    this.#open.delete(key);
    terminal?.kill();
  }

  closeAll() {
    for (const key of [...this.#open.keys()]) this.close(key);
  }
}
