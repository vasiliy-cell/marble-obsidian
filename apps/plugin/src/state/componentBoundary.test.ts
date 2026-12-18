// Enforces docs/client/Client.md's rule for the React layer: "Never calls
// SQLite or the backend directly; everything goes through services." Scans
// every .tsx file outside the sanctioned I/O layers (state/, services/,
// storage/, api/) for direct fetch()/SQLite/storage/api-client access, so a
// future component can't quietly regress this boundary.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";

const SRC_DIR = join(__dirname, "..");
const SANCTIONED_DIRS = ["state", "services", "storage", "api"];

function collectComponentFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectComponentFiles(full));
      continue;
    }
    if (!entry.endsWith(".tsx") || entry.endsWith(".test.tsx")) continue;
    const relativeDir = full.slice(SRC_DIR.length + 1).split(sep)[0];
    if (SANCTIONED_DIRS.includes(relativeDir)) continue;
    out.push(full);
  }
  return out;
}

describe("component I/O boundary", () => {
  const files = collectComponentFiles(SRC_DIR);

  it("found at least one component file to check", () => {
    // Guards against this test silently checking nothing if src/ is reorganized.
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)("%s does not call fetch() or SQLite/storage/api-client directly", (file) => {
    const content = readFileSync(file, "utf-8");
    expect(content).not.toMatch(/\bfetch\(/);
    expect(content).not.toMatch(/from ["'][^"']*\/storage\//);
    expect(content).not.toMatch(/from ["'][^"']*\/api\/client/);
    expect(content).not.toMatch(/sql\.js/);
  });
});
