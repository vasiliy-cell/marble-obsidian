import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // "obsidian" ships no runtime JS ("main": "" -- only type
      // declarations; the real implementation is injected by the Obsidian
      // app). Vite's resolver fails outright on an unresolvable package
      // before Vitest's own node_modules auto-mocking ever gets a chance,
      // so the __mocks__/obsidian.ts stand-in needs this explicit alias.
      obsidian: fileURLToPath(new URL("./__mocks__/obsidian.ts", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
  },
});
