import { build } from "esbuild"
import { mkdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const outfile = resolve(root, "dist/gui-experimental.cjs")

// OpenCode Desktop host's custom require() only exposes this shared module whitelist.
const HOST_EXTERNALS = [
  "@opencode/plugin/gui",
  "@opencode/plugin/rpc",
  "@opencode/schema/rpc",
  "@opencode/client",
  "effect",
  "solid-js",
  "solid-js/web",
  "solid-js/store",
]

mkdirSync(dirname(outfile), { recursive: true })

await build({
  entryPoints: [resolve(root, "src/index.ts")],
  outfile,
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "es2022",
  external: HOST_EXTERNALS,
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
