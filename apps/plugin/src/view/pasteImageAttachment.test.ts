// CLIENT-204 (docs/client/Canvas.md, "Editing": image paste). Unit coverage
// for the pure clipboard-parsing/vault-write helpers CardNode.tsx's two
// editor paths both call -- component-level wiring (the actual onPaste
// handlers) is covered in CardNode.pasteImage.test.tsx.
import { describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import { extractPastedImageFile, savePastedImageAttachment } from "./pasteImageAttachment.js";

function fakeClipboardData(overrides: Partial<DataTransfer>): DataTransfer {
  return { items: [], files: [], ...overrides } as unknown as DataTransfer;
}

describe("extractPastedImageFile", () => {
  it("returns null when clipboardData is null/undefined", () => {
    expect(extractPastedImageFile(null)).toBeNull();
    expect(extractPastedImageFile(undefined)).toBeNull();
  });

  it("returns the image file from items when kind is file and type is an image", () => {
    const file = new File(["binary"], "image.png", { type: "image/png" });
    const clipboardData = fakeClipboardData({
      items: [{ kind: "file", type: "image/png", getAsFile: () => file }] as unknown as DataTransferItemList,
    });
    expect(extractPastedImageFile(clipboardData)).toBe(file);
  });

  it("returns null for a plain-text paste (no image anywhere)", () => {
    const clipboardData = fakeClipboardData({
      items: [{ kind: "string", type: "text/plain", getAsFile: () => null }] as unknown as DataTransferItemList,
    });
    expect(extractPastedImageFile(clipboardData)).toBeNull();
  });

  it("skips a non-image file item", () => {
    const clipboardData = fakeClipboardData({
      items: [
        { kind: "file", type: "text/plain", getAsFile: () => new File(["x"], "notes.txt") },
      ] as unknown as DataTransferItemList,
    });
    expect(extractPastedImageFile(clipboardData)).toBeNull();
  });

  it("falls back to .files when .items has no matching image", () => {
    const file = new File(["binary"], "image.png", { type: "image/png" });
    const clipboardData = fakeClipboardData({
      items: [] as unknown as DataTransferItemList,
      files: [file] as unknown as FileList,
    });
    expect(extractPastedImageFile(clipboardData)).toBe(file);
  });
});

describe("savePastedImageAttachment", () => {
  function fakeApp(): { app: App; getAvailablePathForAttachment: ReturnType<typeof vi.fn>; createBinary: ReturnType<typeof vi.fn> } {
    const getAvailablePathForAttachment = vi.fn(async (filename: string) => `attachments/${filename}`);
    const createBinary = vi.fn(async () => ({}) as never);
    const app = {
      fileManager: { getAvailablePathForAttachment },
      vault: { createBinary },
    } as unknown as App;
    return { app, getAvailablePathForAttachment, createBinary };
  }

  it("saves the file's binary data at the resolved attachment path and returns a wikilink embed", async () => {
    const { app, getAvailablePathForAttachment, createBinary } = fakeApp();
    const file = new File(["binary content"], "image.png", { type: "image/png" });

    const embed = await savePastedImageAttachment(app, "Notes/Current.relief", file);

    expect(getAvailablePathForAttachment).toHaveBeenCalledWith(expect.stringMatching(/^Pasted image .*\.png$/), "Notes/Current.relief");
    expect(createBinary).toHaveBeenCalledTimes(1);
    const [savedPath, savedData] = createBinary.mock.calls[0] as [string, ArrayBuffer];
    const resolvedPath = await getAvailablePathForAttachment.mock.results[0]!.value;
    expect(savedPath).toBe(resolvedPath);
    expect(new TextDecoder().decode(savedData)).toBe("binary content");
    expect(embed).toBe(`![[${savedPath}]]`);
  });

  it("derives the extension from the MIME type when the file has no extension of its own", async () => {
    const { app, getAvailablePathForAttachment } = fakeApp();
    const file = new File(["binary"], "image", { type: "image/png" });

    await savePastedImageAttachment(app, "", file);

    expect(getAvailablePathForAttachment).toHaveBeenCalledWith(expect.stringMatching(/\.png$/), "");
  });

  it("returns null (never throws) when getAvailablePathForAttachment rejects", async () => {
    const app = {
      fileManager: {
        getAvailablePathForAttachment: vi.fn(async () => {
          throw new Error("vault full");
        }),
      },
      vault: { createBinary: vi.fn() },
    } as unknown as App;
    const file = new File(["binary"], "image.png", { type: "image/png" });

    await expect(savePastedImageAttachment(app, "", file)).resolves.toBeNull();
  });

  it("returns null (never throws) when createBinary rejects", async () => {
    const app = {
      fileManager: { getAvailablePathForAttachment: vi.fn(async () => "attachments/image.png") },
      vault: {
        createBinary: vi.fn(async () => {
          throw new Error("permission denied");
        }),
      },
    } as unknown as App;
    const file = new File(["binary"], "image.png", { type: "image/png" });

    await expect(savePastedImageAttachment(app, "", file)).resolves.toBeNull();
  });
});
