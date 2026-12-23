import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const packageRoot = path.dirname(fileURLToPath(import.meta.resolve("pdfjs-dist/package.json")));
const assetDirs = ["cmaps", "standard_fonts", "wasm"];

export function pdfjsAssets(): Plugin {
  let assets: Map<string, string>;

  return {
    name: "pdfjs-assets",
    async configResolved() {
      const groups = await Promise.all(assetDirs.map(async dir =>
        (await readdir(path.join(packageRoot, dir), { withFileTypes: true }))
          .filter(entry => entry.isFile())
          .map(entry => [`pdfjs/${dir}/${entry.name}`, path.join(packageRoot, dir, entry.name)] as const)
      ));
      assets = new Map(groups.flat());
    },
    configureServer(server) {
      const prefix = server.config.base;
      server.middlewares.use((request, response, next) => {
        const url = request.url?.split("?", 1)[0];
        if (!url?.startsWith(prefix) || !["GET", "HEAD"].includes(request.method ?? "")) return next();
        const asset = assets.get(url.slice(prefix.length));
        if (!asset) return next();
        const extension = path.extname(asset);
        const mime = extension === ".wasm" ? "application/wasm" :
          extension === ".js" ? "text/javascript" : "application/octet-stream";
        void readFile(asset).then(bytes => {
          response.setHeader("Content-Type", mime);
          response.setHeader("Content-Length", bytes.length);
          response.end(request.method === "HEAD" ? undefined : bytes);
        }, next);
      });
    },
    async generateBundle() {
      await Promise.all([...assets].map(async ([fileName, asset]) => {
        this.emitFile({ type: "asset", fileName, source: await readFile(asset) });
      }));
    },
  };
}
