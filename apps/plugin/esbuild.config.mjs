import esbuild from "esbuild";
import process from "node:process";
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import builtins from "builtin-modules";

const production = process.argv.includes("production");
const watch = process.argv.includes("watch");

// sql.js's WASM binary is loaded at runtime via the Vault adapter (see
// storage/pluginDb.ts), not bundled into main.js — it must ship as a sibling
// file alongside main.js/manifest.json, same as any other plugin asset.
copyFileSync(createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm"), "sql-wasm.wasm");

// `styles.css` is Obsidian's one sanctioned CSS delivery mechanism (auto-
// loaded alongside main.js/manifest.json for every plugin) -- three sources
// all land in it: React Flow's own stylesheet, Marble's own authored CSS
// (view/marble.css), and KaTeX's vendored CSS (view/katex.css). Concatenated
// at build time rather than each plugin injecting a runtime `<style>` tag
// (the previous approach, before an Obsidian plugin-review rule flagged
// it) -- Obsidian explicitly disallows creating/attaching `<style>`
// elements at runtime; all plugin CSS must ship via this one static file.
writeFileSync(
  "styles.css",
  [
    readFileSync(createRequire(import.meta.url).resolve("@xyflow/react/dist/style.css"), "utf8"),
    readFileSync("src/view/marble.css", "utf8"),
    readFileSync("src/view/katex.css", "utf8"),
  ].join("\n"),
);

// CLIENT-209 (services/localServerBootstrap.ts, docs/backend/LocalHost.md
// "Automatic (default)"): the plugin bootstraps its own local backend, which
// needs apps/server's requirements.txt/alembic.ini/migrations/src on disk to
// pip-install and run `alembic upgrade head` against (migrations/env.py's
// own `sys.path.insert(0, "../src")` needs the real `marble_server` package,
// not just the requirements list). Ships as a sibling `server/` folder next
// to main.js, same build-time asset-copy convention as sql-wasm.wasm/
// styles.css above. `__pycache__` is excluded — build output, not source.
// `.claude` is excluded too (BACKEND-032 release-packaging pass found stray,
// empty, globally-gitignored `.claude/.cc-writes/` scratch dirs physically
// present under a live dev machine's `apps/server/src` leaking into a real
// built `server-assets.zip` — harmless content-wise, but tooling noise that
// has no business shipping to an end user regardless of what a given
// contributor's own machine happens to have on disk).
rmSync("server", { recursive: true, force: true });
mkdirSync("server", { recursive: true });
copyFileSync("../server/requirements.txt", "server/requirements.txt");
copyFileSync("../server/alembic.ini", "server/alembic.ini");
const skipDevArtifacts = (src) => !src.includes("__pycache__") && !src.includes("/.claude");
cpSync("../server/migrations", "server/migrations", { recursive: true, filter: skipDevArtifacts });
cpSync("../server/src", "server/src", { recursive: true, filter: skipDevArtifacts });

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: [
    "obsidian",
    "electron",
    "@codemirror/autocomplete",
    "@codemirror/collab",
    "@codemirror/commands",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/common",
    "@lezer/highlight",
    "@lezer/lr",
    ...builtins,
  ],
  format: "cjs",
  target: "es2018",
  logLevel: "info",
  sourcemap: production ? false : "inline",
  treeShaking: true,
  outfile: "main.js",
  minify: production,
});

if (watch) {
  await context.watch();
} else {
  await context.rebuild();
  await context.dispose();
}
