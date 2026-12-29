import { existsSync } from "node:fs";
import { win32 } from "node:path";

/** Windows looks in the current folder first, so a downloaded project could supply its own git.exe. */
export function findProgram(name, { platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (platform !== "win32") return name;
  const path = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  for (const folder of path.split(";")) {
    const file = win32.join(folder, `${name}.exe`);
    if (/^[a-z]:\\/i.test(folder) && exists(file)) return file;
  }
  throw Object.assign(new Error(`${name} was not found`), { code: "ENOENT" });
}
