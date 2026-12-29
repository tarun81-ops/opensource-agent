import { copyFile, mkdir } from "node:fs/promises";
import { build } from "esbuild";

await mkdir("dist", { recursive: true });
await build({
  entryPoints: { app: "src/ui/app.js", "editor.worker": "monaco-editor/editor/editor.worker.js" },
  outdir: "dist", bundle: true, minify: true, format: "esm", target: "chrome140", loader: { ".ttf": "file", ".woff2": "file" }, logLevel: "warning",
});
await copyFile("src/ui/index.html", "dist/index.html");
