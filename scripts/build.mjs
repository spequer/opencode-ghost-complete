import { build } from "esbuild"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
// The 2.6+ Psychoscript host loads gui/plugin.toml and its CommonJS entry; it provides @opencode/plugin itself.
await build({
  entryPoints: [resolve(root, "src/gui/init.ts")],
  outfile: resolve(root, "gui/init.js"),
  bundle: true,
  format: "cjs",
  platform: "neutral",
  target: "es2022",
  external: ["@opencode/plugin", "@opencode/ui"],
  sourcemap: false,
  minify: false,
  logLevel: "info",
})

// The server part runs in the OpenCode server (Bun) as an ES module; the host provides @opencode/plugin.
await build({
  entryPoints: [resolve(root, "src/server.ts")],
  outfile: resolve(root, "dist/server.js"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: "es2022",
  external: ["@opencode/plugin", "@opencode/plugin/*", "effect"],
  sourcemap: false,
  minify: false,
  logLevel: "info",
})
