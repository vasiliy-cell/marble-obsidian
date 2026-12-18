// CLIENT-204 (docs/client/Canvas.md, "Editing": card editing has no
// reference implementation for image paste anywhere in the codebase --
// native Obsidian writes a pasted image to the vault's attachment folder
// and inserts a `![[...]]` embed at the cursor; this module gives both card
// editor paths (CardNode.tsx's `FallbackCardEditorTextarea` and
// `LivePreviewCardEditor`) that same behavior from one shared place, rather
// than each reimplementing it). Both `app.fileManager
// .getAvailablePathForAttachment` and `app.vault.createBinary` are real,
// documented public Obsidian API (unlike embeddedMarkdownEditor.ts's own
// internal-shape resolution) -- no feature-detection dance needed beyond a
// plain try/catch, since a failure here (a full vault, a permissions error)
// is an ordinary runtime failure, not a reverse-engineered shape mismatch.
import type { App } from "obsidian";

/** Finds the first pasted image file in a paste event's `clipboardData` --
 *  `items` is checked first (the standard, richer API; `kind === "file"`
 *  covers a real OS-level image copy, not just a dragged file), `files` as
 *  a fallback for a clipboard shape that only ever populates that. `null`
 *  means "no image was pasted" -- the caller's cue to leave the paste
 *  entirely alone so a plain-text paste's native behavior is unchanged. */
export function extractPastedImageFile(clipboardData: DataTransfer | null | undefined): File | null {
  if (!clipboardData) return null;
  for (const item of Array.from(clipboardData.items ?? [])) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  for (const file of Array.from(clipboardData.files ?? [])) {
    if (file.type.startsWith("image/")) return file;
  }
  return null;
}

/** A pasted image file's own name is rarely meaningful (a browser/OS
 *  clipboard image commonly has none at all, or a generic one) -- falls
 *  back to a timestamped name in the same "Pasted image ..." shape
 *  Obsidian's own native paste handling uses, keyed off the MIME type when
 *  the file itself carries no usable extension. */
function attachmentFilename(file: File): string {
  const extension = file.name.includes(".") ? file.name.split(".").pop()! : (file.type.split("/")[1] ?? "png");
  return `Pasted image ${Date.now()}.${extension}`;
}

/** Saves a pasted image as a vault attachment (matching native Obsidian's
 *  "paste an image anywhere -> it's written to the attachment folder"
 *  behavior) and returns the `![[<path>]]` embed to insert at the cursor,
 *  or `null` if saving failed -- the caller's cue to leave the paste as a
 *  no-op rather than insert a broken embed for a file that was never
 *  actually saved. `sourcePath` is the vault path of the currently open
 *  `.relief` file, if any, used the same way Obsidian's own "same folder as
 *  current file" attachment setting would use it; an empty string (a card
 *  has no backing `TFile` of its own) falls back to whatever the
 *  vault-wide attachment setting resolves to. */
export async function savePastedImageAttachment(app: App, sourcePath: string, file: File): Promise<string | null> {
  try {
    const path = await app.fileManager.getAvailablePathForAttachment(attachmentFilename(file), sourcePath);
    await app.vault.createBinary(path, await file.arrayBuffer());
    return `![[${path}]]`;
  } catch {
    return null;
  }
}
