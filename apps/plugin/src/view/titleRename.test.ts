import { describe, expect, it, vi } from "vitest";
import type { App, TFile, TFolder } from "obsidian";
import { renamedPath, wireTitleRename } from "./titleRename.js";

function fakeFile(path: string, basename: string, extension: string, parentPath = "/"): TFile {
  return {
    path,
    basename,
    extension,
    parent: { path: parentPath } as TFolder,
  } as TFile;
}

function fakeApp(renameFile: (file: TFile, newPath: string) => Promise<void> = async () => {}) {
  return { fileManager: { renameFile } } as unknown as App;
}

describe("renamedPath", () => {
  it("keeps the file's folder and extension, swapping only the basename", () => {
    const file = fakeFile("Marble/Physics.relief", "Physics", "relief", "Marble");
    expect(renamedPath(file, "Mechanics")).toBe("Marble/Mechanics.relief");
  });

  it("omits the folder prefix for a vault-root file", () => {
    const file = fakeFile("Physics.relief", "Physics", "relief", "/");
    expect(renamedPath(file, "Mechanics")).toBe("Mechanics.relief");
  });
});

describe("wireTitleRename", () => {
  function setup(basename = "Physics") {
    const titleEl = document.createElement("div");
    titleEl.textContent = basename;
    document.body.appendChild(titleEl);
    const file = fakeFile(`${basename}.relief`, basename, "relief");
    return { titleEl, file };
  }

  it("clicking swaps the title for an editable input pre-filled with the basename", () => {
    const { titleEl, file } = setup();
    const app = fakeApp();
    wireTitleRename(titleEl, app, () => file);

    titleEl.click();

    const input = titleEl.querySelector("input");
    expect(input).not.toBeNull();
    expect(input!.value).toBe("Physics");
  });

  it("Enter with a new name renames the file and shows the new name", async () => {
    const { titleEl, file } = setup();
    const renameFile = vi.fn().mockResolvedValue(undefined);
    const app = fakeApp(renameFile);
    wireTitleRename(titleEl, app, () => file);

    titleEl.click();
    const input = titleEl.querySelector("input")!;
    input.value = "Mechanics";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await Promise.resolve();
    await Promise.resolve();

    expect(renameFile).toHaveBeenCalledWith(file, "Mechanics.relief");
    expect(titleEl.querySelector("input")).toBeNull();
    expect(titleEl.textContent).toBe("Mechanics");
  });

  it("Escape cancels without renaming and restores the original title", () => {
    const { titleEl, file } = setup();
    const renameFile = vi.fn();
    const app = fakeApp(renameFile);
    wireTitleRename(titleEl, app, () => file);

    titleEl.click();
    const input = titleEl.querySelector("input")!;
    input.value = "Mechanics";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(renameFile).not.toHaveBeenCalled();
    expect(titleEl.querySelector("input")).toBeNull();
    expect(titleEl.textContent).toBe("Physics");
  });

  it("an empty name is treated as a cancel, not a rename to a blank name", async () => {
    const { titleEl, file } = setup();
    const renameFile = vi.fn();
    const app = fakeApp(renameFile);
    wireTitleRename(titleEl, app, () => file);

    titleEl.click();
    const input = titleEl.querySelector("input")!;
    input.value = "   ";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await Promise.resolve();

    expect(renameFile).not.toHaveBeenCalled();
    expect(titleEl.textContent).toBe("Physics");
  });

  it("submitting the same name is a no-op, not a redundant rename call", async () => {
    const { titleEl, file } = setup();
    const renameFile = vi.fn();
    const app = fakeApp(renameFile);
    wireTitleRename(titleEl, app, () => file);

    titleEl.click();
    const input = titleEl.querySelector("input")!;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await Promise.resolve();

    expect(renameFile).not.toHaveBeenCalled();
  });

  it("a failed rename reverts the title back to the original", async () => {
    const { titleEl, file } = setup();
    const renameFile = vi.fn().mockRejectedValue(new Error("name already taken"));
    const app = fakeApp(renameFile);
    wireTitleRename(titleEl, app, () => file);

    titleEl.click();
    const input = titleEl.querySelector("input")!;
    input.value = "Mechanics";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(titleEl.textContent).toBe("Physics");
  });

  it("a second click while already editing does not nest another input", () => {
    const { titleEl, file } = setup();
    const app = fakeApp();
    wireTitleRename(titleEl, app, () => file);

    titleEl.click();
    titleEl.click();

    expect(titleEl.querySelectorAll("input")).toHaveLength(1);
  });

  it("does nothing when there's no current file", () => {
    const { titleEl } = setup();
    const app = fakeApp();
    wireTitleRename(titleEl, app, () => null);

    titleEl.click();

    expect(titleEl.querySelector("input")).toBeNull();
  });

  it("the returned cleanup function stops the click handler from firing again", () => {
    const { titleEl, file } = setup();
    const app = fakeApp();
    const cleanup = wireTitleRename(titleEl, app, () => file);

    cleanup();
    titleEl.click();

    expect(titleEl.querySelector("input")).toBeNull();
  });
});
