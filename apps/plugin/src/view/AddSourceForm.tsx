// Add-source form (CHAT-007, docs/client/Chat.md "Adding a source": "A `+`
// button in the panel opens a large centered modal listing every supported
// source type: Vault Notes, URLs, Plain Text, Local Files. The user
// picks a type and uploads/enters that source; the modal closes and the
// source appears in the panel."). Pure presentation + form state: the actual
// upload calls (state/actions.ts's `addSource`, which goes through
// services/sourcesService.ts) are injected as props so
// this component never touches api/client.ts, the Vault, or the filesystem
// directly (docs/client/Client.md: "everything goes through services").
//
// CLIENT-107: Chat.md's "Adding a source" now describes two real steps
// instead of one shared form -- a "chooser" step (five large centered
// buttons) and, once a type is picked, "that type's own dedicated dialog".
// `step` drives which one renders: "choose", or the picked `SourceTypeChoice`
// itself.
//
// CLIENT-124: the Vault Note dialog used to be a custom text input wired to
// Obsidian's own note-search suggest (CLIENT-093/CLIENT-108), then (project-
// owner interim decision, Chat.md 2026-07-23) the same native-OS-file-picker
// treatment as Local Files, scoped to the vault's own folder.
//
// CLIENT-203 (project-owner decision 2026-08-29, reversing the 2026-07-23
// interim): the native file picker is gone. The Vault Note dialog now uses
// `VaultNoteSuggest`, the same `[[`-identical vault-scoped suggester built
// for the wikilink popup. `vaultNoteFiles` is supplied by AddSourceModal.tsx
// (the one place that touches `app.vault`) so this component stays free of
// any Obsidian import, same as every other prop here.
import { useEffect, useState } from "react";
import { VaultNoteSuggest } from "./VaultNoteSuggest.js";
import type { VaultFileOption } from "./wikilinkSuggest.js";

export type SourceTypeChoice = "vaultNote" | "url" | "text" | "file";

const SOURCE_TYPES: { value: SourceTypeChoice; label: string; dialogTitle: string }[] = [
  { value: "vaultNote", label: "Vault Notes", dialogTitle: "Add a vault note" },
  { value: "url", label: "URL", dialogTitle: "Add from a URL" },
  { value: "text", label: "Plain Text", dialogTitle: "Add plain text" },
  { value: "file", label: "Local Files", dialogTitle: "Add a local file" },
];

export interface AddSourceFormProps {
  /** Sources already attached to the current Canvas (docs/client/Chat.md,
   * "Adding a source": "a small running count of how many sources are
   * already attached to the current Canvas"). */
  sourceCount: number;
  /** CLIENT-203: every markdown file in the vault, supplied by
   * AddSourceModal.tsx (`app.vault.getMarkdownFiles()`) for `VaultNoteSuggest`
   * to filter/rank -- vault-scoped by construction, since there's nothing
   * outside this list to pick. */
  vaultNoteFiles: VaultFileOption[];
  /** CLIENT-203: the chosen note's vault-relative path, resolved to a real
   * `TFile` by AddSourceModal.tsx (the one place that touches `app.vault`). */
  onSubmitVaultNote: (path: string) => Promise<void>;
  onSubmitUrl: (url: string) => Promise<void>;
  onSubmitText: (content: string) => Promise<void>;
  onSubmitFile: (file: File) => Promise<void>;
  /** CLIENT-130: the per-type dialog step is narrower than the type-chooser
   * step (docs/client/Chat.md, "Adding a source": that second step "is
   * narrower still"), and that width lives on the host Modal's `modalEl`
   * (AddSourceModal.tsx), not anything this pure component renders itself --
   * so it reports its own step transitions upward instead. */
  onDialogStepChange?: (isDialogStep: boolean) => void;
  /** CLIENT-132: the corner `×` closes the whole modal when already on the
   * type-picker step (docs/client/Chat.md, "Adding a source"). Closing the
   * host Obsidian `Modal` is host-only, same reasoning as
   * `onDialogStepChange` above -- this pure component only ever decides
   * *whether* to close (based on its own `step` state), never *how*. */
  onClose: () => void;
}

type Status = { kind: "idle" } | { kind: "pending" } | { kind: "error"; message: string };

export function AddSourceForm(props: AddSourceFormProps): React.JSX.Element {
  const [step, setStep] = useState<"choose" | SourceTypeChoice>("choose");
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const { onDialogStepChange } = props;
  useEffect(() => {
    onDialogStepChange?.(step !== "choose");
  }, [step, onDialogStepChange]);

  async function run(action: () => Promise<void>): Promise<void> {
    setStatus({ kind: "pending" });
    try {
      await action();
      setStatus({ kind: "idle" });
    } catch (err) {
      setStatus({ kind: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (step === "url") {
      await run(() => props.onSubmitUrl(url));
    } else if (step === "text") {
      await run(() => props.onSubmitText(text));
    }
  }

  async function handleFileChange(
    event: React.ChangeEvent<HTMLInputElement>,
    onFile: (file: File) => Promise<void>,
  ): Promise<void> {
    const file = event.target.files?.[0];
    if (!file) return;
    await run(() => onFile(file));
    event.target.value = "";
  }

  function chooseType(value: SourceTypeChoice): void {
    setStep(value);
    setStatus({ kind: "idle" });
  }

  function backToChoices(): void {
    setStep("choose");
    setStatus({ kind: "idle" });
  }

  // CLIENT-132: docs/client/Chat.md, "Adding a source" -- "a per-type
  // dialog's own navigation back to the type-picker step is a plain `×` in
  // its top-right corner ... the same corner control fully closes the modal
  // when already on the root type-picker step, so it's one consistent,
  // position-stable affordance rather than two different controls swapping
  // in and out." One button, rendered identically on both steps below;
  // which of the two behaviors it performs is decided here from `step`.
  function handleCornerClose(): void {
    if (step === "choose") {
      props.onClose();
    } else {
      backToChoices();
    }
  }

  const cornerCloseButton = (
    <button
      type="button"
      className="marble-add-source-modal__close"
      aria-label={step === "choose" ? "Close" : "Back to source types"}
      onClick={handleCornerClose}
    >
      ×
    </button>
  );

  if (step === "choose") {
    return (
      <div className="marble-add-source-modal">
        {cornerCloseButton}
        <h2 className="marble-add-source-modal__title">Add source</h2>
        <p className="marble-add-source-modal__count">
          {props.sourceCount} source{props.sourceCount === 1 ? "" : "s"} already attached to this Canvas
        </p>
        <div className="marble-add-source-modal__types" role="group" aria-label="Source type">
          {SOURCE_TYPES.map((option) => (
            <button
              key={option.value}
              type="button"
              className="marble-add-source-modal__type-button"
              onClick={() => chooseType(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
    );
  }

  const activeType = SOURCE_TYPES.find((option) => option.value === step)!;

  // CLIENT-131: docs/client/Chat.md, "Adding a source" -- "that type's
  // submit ('Add') button sits inline with its input, in the same row,
  // matching the input's own height, rather than stacked on its own line
  // below." Hoisted once and reused across the two text-entry steps
  // (url/text) below, each of which wraps it and its own field in a
  // shared `__row` container -- see that container's own comment in
  // styles.ts for how the "matching height" part works.
  const submitButton = (
    <button type="submit" className="marble-button marble-button--primary" disabled={status.kind === "pending"}>
      Add
    </button>
  );

  return (
    <div className="marble-add-source-modal">
      {cornerCloseButton}
      <h2 className="marble-add-source-modal__title">{activeType.dialogTitle}</h2>

      {step === "vaultNote" ? (
        <VaultNoteSuggest
          files={props.vaultNoteFiles}
          onSelect={(file) => void run(() => props.onSubmitVaultNote(file.path))}
        />
      ) : step === "file" ? (
        <label className="marble-add-source-modal__file-picker marble-button marble-button--primary">
          Choose File
          <input
            type="file"
            className="marble-add-source-modal__file-input"
            onChange={(e) => void handleFileChange(e, props.onSubmitFile)}
          />
        </label>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)}>
          {step === "url" && (
            // Live-testing report 2026-09-07: dropped the visible "URL"
            // label -- the dialog is already titled "Add from a URL"
            // immediately above (same reasoning as Plain Text's "Text"
            // label below).
            <div className="marble-add-source-modal__input-shell">
              <input
                type="url"
                className="marble-add-source-modal__field marble-add-source-modal__field--text-entry"
                aria-label="URL"
                value={url}
                required
                onChange={(e) => setUrl(e.target.value)}
              />
              {submitButton}
            </div>
          )}
          {step === "text" && (
            // Live-testing report 2026-09-07: dropped the visible "Text"
            // label -- the dialog is already titled "Add plain text"
            // immediately above, so a second, redundant label just added
            // clutter. aria-label keeps the field named for screen readers.
            <div className="marble-add-source-modal__input-shell marble-add-source-modal__input-shell--textarea">
              <textarea
                className="marble-add-source-modal__field marble-add-source-modal__field--textarea"
                aria-label="Text"
                value={text}
                required
                onChange={(e) => setText(e.target.value)}
              />
              <div className="marble-add-source-modal__input-shell__actions">{submitButton}</div>
            </div>
          )}
        </form>
      )}
      {status.kind === "error" && <p role="alert">{status.message}</p>}
    </div>
  );
}
