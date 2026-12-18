import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AddSourceForm } from "./AddSourceForm.js";

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

/** Set a controlled <input>/<textarea>/<select>'s value via React's native setter, then fire "input"/"change". */
function setValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? window.HTMLSelectElement.prototype
        : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

/** CLIENT-107: the type-selection step is a row of buttons, not a radio group -- picking a type now
 * means clicking its chooser button (opening that type's own dedicated dialog), not checking a radio. */
function chooseType(container: HTMLElement, label: string): void {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>(".marble-add-source-modal__type-button")).find(
    (el) => el.textContent === label,
  )!;
  act(() => {
    button.click();
  });
}

/** CLIENT-132: the "← Back" text button is gone -- returning to the chooser
 * from a per-type dialog is now the same top-right corner `×` that closes
 * the whole modal on the chooser step itself. */
function goBack(container: HTMLElement): void {
  act(() => {
    container.querySelector<HTMLButtonElement>(".marble-add-source-modal__close")!.click();
  });
}

function baseProps() {
  return {
    sourceCount: 0,
    vaultNoteFiles: [
      { path: "Physics.md", basename: "Physics" },
      { path: "Folder/Other.md", basename: "Other" },
    ],
    onSubmitVaultNote: vi.fn().mockResolvedValue(undefined),
    onSubmitUrl: vi.fn().mockResolvedValue(undefined),
    onSubmitText: vi.fn().mockResolvedValue(undefined),
    onSubmitFile: vi.fn().mockResolvedValue(undefined),
    onClose: vi.fn(),
  };
}

describe("AddSourceForm (CHAT-007)", () => {
  it("lists every supported source type as a chooser button, with a centered title (CLIENT-107)", async () => {
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<AddSourceForm {...baseProps()} />);
      });

      const title = container.querySelector(".marble-add-source-modal__title")!;
      expect(title.tagName).toBe("H2");
      expect(title.textContent).toBe("Add source");

      const labels = Array.from(container.querySelectorAll(".marble-add-source-modal__type-button")).map(
        (el) => el.textContent,
      );
      expect(labels).toEqual(["Vault Notes", "URL", "Plain Text", "Local Files"]);

      // Not a radio group any more -- no dedicated form/fields until a type is picked.
      expect(container.querySelector("form")).toBeNull();
      expect(container.querySelector('input[type="radio"]')).toBeNull();
    });
  });

  it("picking a type opens that type's own dedicated dialog, with a corner × to return to the chooser (CLIENT-107, CLIENT-132)", async () => {
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<AddSourceForm {...baseProps()} />);
      });

      chooseType(container, "URL");

      // The chooser row is gone; a dedicated dialog with its own title and corner × is up instead.
      expect(container.querySelector(".marble-add-source-modal__types")).toBeNull();
      expect(container.querySelector(".marble-add-source-modal__close")).not.toBeNull();
      expect(container.querySelector(".marble-add-source-modal__title")?.textContent).toBe("Add from a URL");
      expect(container.querySelector('input[type="url"]')).not.toBeNull();

      goBack(container);

      expect(container.querySelector(".marble-add-source-modal__types")).not.toBeNull();
      expect(container.querySelector(".marble-add-source-modal__title")?.textContent).toBe("Add source");
    });
  });

  it("no longer shows a separate '← Back' text button anywhere (CLIENT-132 acceptance)", async () => {
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<AddSourceForm {...baseProps()} />);
      });

      expect(container.querySelector(".marble-add-source-modal__back")).toBeNull();
      expect(container.textContent).not.toContain("Back");

      chooseType(container, "URL");
      expect(container.querySelector(".marble-add-source-modal__back")).toBeNull();
      expect(container.textContent).not.toContain("Back");
    });
  });

  it("the corner × returns to the type-picker step from a per-type dialog, without closing the modal (CLIENT-132 acceptance)", async () => {
    await withContainer(async (container, root) => {
      const props = baseProps();
      await act(async () => {
        root.render(<AddSourceForm {...props} />);
      });

      chooseType(container, "URL");
      expect(container.querySelector(".marble-add-source-modal__title")?.textContent).toBe("Add from a URL");

      act(() => {
        container.querySelector<HTMLButtonElement>(".marble-add-source-modal__close")!.click();
      });

      expect(container.querySelector(".marble-add-source-modal__title")?.textContent).toBe("Add source");
      expect(props.onClose).not.toHaveBeenCalled();
    });
  });

  it("the corner × closes the whole modal when already on the type-picker step (CLIENT-132 acceptance)", async () => {
    await withContainer(async (container, root) => {
      const props = baseProps();
      await act(async () => {
        root.render(<AddSourceForm {...props} />);
      });

      act(() => {
        container.querySelector<HTMLButtonElement>(".marble-add-source-modal__close")!.click();
      });

      expect(props.onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("opens a vault-scoped suggester (not a native file picker) for the Vault Note dialog, filtered by typing and picked by click (CLIENT-203)", async () => {
    await withContainer(async (container, root) => {
      const props = baseProps();
      await act(async () => {
        root.render(<AddSourceForm {...props} />);
      });

      chooseType(container, "Vault Notes");
      expect(container.querySelector("form")).toBeNull();
      // No native OS file dialog anywhere in this step.
      expect(container.querySelector('input[type="file"]')).toBeNull();

      const searchInput = container.querySelector<HTMLInputElement>(".marble-vault-note-suggest__input")!;
      expect(searchInput).not.toBeNull();

      // Unfiltered: every vault markdown file is listed, alphabetically
      // (an empty query ties every basename at match-index 0, same as
      // filterVaultFiles's own wikilink-autocomplete ordering).
      let items = Array.from(container.querySelectorAll(".marble-vault-note-suggest__item"));
      expect(items.map((el) => el.textContent)).toEqual(["Other", "Physics"]);

      // Typing filters/ranks the list, same as `[[` wikilink autocomplete.
      setValue(searchInput, "oth");
      items = Array.from(container.querySelectorAll(".marble-vault-note-suggest__item"));
      expect(items.map((el) => el.textContent)).toEqual(["Other"]);

      await act(async () => {
        items[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(props.onSubmitVaultNote).toHaveBeenCalledWith("Folder/Other.md");
      expect(props.onSubmitFile).not.toHaveBeenCalled();
    });
  });

  it("shows a running count of sources already attached to the current Canvas, pluralized correctly (CLIENT-093)", async () => {
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<AddSourceForm {...baseProps()} sourceCount={1} />);
      });
      expect(container.querySelector(".marble-add-source-modal__count")?.textContent).toBe(
        "1 source already attached to this Canvas",
      );
    });

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<AddSourceForm {...baseProps()} sourceCount={4} />);
      });
      expect(container.querySelector(".marble-add-source-modal__count")?.textContent).toBe(
        "4 sources already attached to this Canvas",
      );
    });
  });

  it("submits the entered URL when the URL dialog is used", async () => {
    await withContainer(async (container, root) => {
      const props = baseProps();
      await act(async () => {
        root.render(<AddSourceForm {...props} />);
      });

      chooseType(container, "URL");
      setValue(container.querySelector<HTMLInputElement>('input[type="url"]')!, "https://example.com/article");

      await act(async () => {
        container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });

      expect(props.onSubmitUrl).toHaveBeenCalledWith("https://example.com/article");
    });
  });

  it("submits the entered text when the Plain Text dialog is used", async () => {
    await withContainer(async (container, root) => {
      const props = baseProps();
      await act(async () => {
        root.render(<AddSourceForm {...props} />);
      });

      chooseType(container, "Plain Text");
      setValue(container.querySelector<HTMLTextAreaElement>("textarea")!, "some pasted notes");

      await act(async () => {
        container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });

      expect(props.onSubmitText).toHaveBeenCalledWith("some pasted notes");
    });
  });

  it("submits the chosen file when the Local Files dialog is used, via a styled file-picker control (no submit button)", async () => {
    await withContainer(async (container, root) => {
      const props = baseProps();
      await act(async () => {
        root.render(<AddSourceForm {...props} />);
      });

      chooseType(container, "Local Files");
      expect(container.querySelector("form")).toBeNull();

      // Styled as a real design-system control (CLIENT-107), not a bare default browser button.
      const picker = container.querySelector(".marble-add-source-modal__file-picker")!;
      expect(picker.classList.contains("marble-button")).toBe(true);
      expect(picker.classList.contains("marble-button--primary")).toBe(true);
      expect(picker.textContent).toBe("Choose File");

      const fileInput = picker.querySelector<HTMLInputElement>(
        'input[type="file"].marble-add-source-modal__file-input',
      )!;
      const file = new File(["hello"], "notes.txt", { type: "text/plain" });
      Object.defineProperty(fileInput, "files", { value: [file] });
      await act(async () => {
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      });

      expect(props.onSubmitFile).toHaveBeenCalledWith(file);
    });
  });

  it("gives the URL input and Plain Text textarea the larger text-entry field classes (CLIENT-074)", async () => {
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<AddSourceForm {...baseProps()} />);
      });

      const options = container.querySelectorAll(".marble-add-source-modal__type-button");
      expect(options).toHaveLength(4);

      chooseType(container, "URL");
      expect(
        container.querySelector('input[type="url"]')?.classList.contains("marble-add-source-modal__field--text-entry"),
      ).toBe(true);

      goBack(container);
      chooseType(container, "Plain Text");
      expect(
        container.querySelector("textarea")?.classList.contains("marble-add-source-modal__field--textarea"),
      ).toBe(true);
    });
  });

  it("renders the Add button inline with its field, in the same row, for URL/Plain Text (CLIENT-131)", async () => {
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<AddSourceForm {...baseProps()} />);
      });

      chooseType(container, "URL");
      let row = container.querySelector(".marble-add-source-modal__input-shell")!;
      expect(row.querySelector('input[type="url"]')).not.toBeNull();
      expect(row.querySelector("button.marble-button--primary")?.textContent).toBe("Add");
      // The button used to sit outside the field's row, as a form-level sibling.
      expect(container.querySelector("form")!.querySelector(":scope > button")).toBeNull();

      goBack(container);
      chooseType(container, "Plain Text");
      row = container.querySelector(".marble-add-source-modal__input-shell")!;
      expect(row.querySelector("textarea")).not.toBeNull();
      expect(row.querySelector("button.marble-button--primary")?.textContent).toBe("Add");
    });
  });

  it("reports dialog-step transitions via onDialogStepChange so the host Modal can narrow itself for the per-type dialog (CLIENT-130)", async () => {
    await withContainer(async (container, root) => {
      const props = baseProps();
      const onDialogStepChange = vi.fn();
      await act(async () => {
        root.render(<AddSourceForm {...props} onDialogStepChange={onDialogStepChange} />);
      });

      // Mounting on the chooser step reports `false`.
      expect(onDialogStepChange).toHaveBeenLastCalledWith(false);

      chooseType(container, "URL");
      expect(onDialogStepChange).toHaveBeenLastCalledWith(true);

      goBack(container);
      expect(onDialogStepChange).toHaveBeenLastCalledWith(false);
    });
  });

  it("shows an error message when a submission rejects, without throwing", async () => {
    await withContainer(async (container, root) => {
      const props = baseProps();
      props.onSubmitUrl.mockRejectedValueOnce(new Error("network down"));
      await act(async () => {
        root.render(<AddSourceForm {...props} />);
      });

      chooseType(container, "URL");
      setValue(container.querySelector<HTMLInputElement>('input[type="url"]')!, "https://example.com");

      await act(async () => {
        container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });

      expect(container.querySelector('[role="alert"]')?.textContent).toBe("network down");
    });
  });
});
