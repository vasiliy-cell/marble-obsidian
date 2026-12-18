import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SettingsForm, type BaseSystemPromptState, type ProviderListState, type ProviderOption, type SettingsFormValues } from "./SettingsForm.js";
import { FALLBACK_PROVIDERS } from "../services/providersService.js";

const LOADED_BASE_PROMPT: BaseSystemPromptState = { status: "loaded", prompt: "You are Marble's AI." };

const LOADED_PROVIDERS: ProviderListState = {
  status: "loaded",
  providers: [
    { name: "gemini", label: "Gemini", configured: true },
    { name: "claude", label: "Claude", configured: true },
  ],
};

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

/** Set a controlled <input>'s value via React's native setter, then fire "input". */
function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Finds the `<input>` inside the `.marble-settings-row` whose label text
 * includes `labelText` -- needed once a section has more than one `type="text"`
 * input (e.g. the two CLI path override fields), where a bare `querySelector`
 * would be ambiguous. */
function findRowInput(container: HTMLElement, labelText: string): HTMLInputElement {
  const row = Array.from(container.querySelectorAll(".marble-settings-row")).find((el) =>
    el.querySelector(".marble-settings-row__label")?.textContent?.includes(labelText),
  )!;
  return row.querySelector("input")!;
}

/** Same as setInputValue but for a controlled <textarea>. */
function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
  setter.call(textarea, value);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

const DEFAULT_VALUES: SettingsFormValues = {
  apiBaseUrl: "http://127.0.0.1:8000",
  provider: "gemini",
  model: null,
  defaultReviewMode: false,
  reviewGraceDays: 2,
  canvasFullSnapshotThresholdOverride: null,
  reduceMotion: false,
  removeChatSessionOnCanvasDelete: false,
  doubleClickCreatesCard: true,
  autoStartLocalServerOnLaunch: true,
  geminiApiKey: "",
  claudeCliPath: "",
  codexCliPath: "",
  systemPromptOverride: "",
};

describe("SettingsForm", () => {
  it("commits an edited API endpoint on blur (acceptance: changing the endpoint affects requests)", async () => {
    const onChange = vi.fn();

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={DEFAULT_VALUES} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
      setInputValue(input, "https://marble.example.com");
      await act(async () => {
        input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });

      expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_VALUES, apiBaseUrl: "https://marble.example.com" });
    });
  });

  it("commits Default Review Mode immediately on toggle (acceptance: read at generation-apply time)", async () => {
    const onChange = vi.fn();

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={DEFAULT_VALUES} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const checkbox = Array.from(container.querySelectorAll('input[type="checkbox"]')).find((el) =>
        el.parentElement?.textContent?.includes("Default Review Mode"),
      ) as HTMLInputElement;

      await act(async () => {
        checkbox.click();
      });

      expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_VALUES, defaultReviewMode: true });
    });
  });

  it("commits a provider change immediately", async () => {
    const onChange = vi.fn();

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={DEFAULT_VALUES} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const select = container.querySelector<HTMLSelectElement>("select")!;
      await act(async () => {
        select.value = "claude";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });

      expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_VALUES, provider: "claude" });
    });
  });

  // CLIENT-200 acceptance: "Dropdown lists exactly what GET /providers
  // returns, disabled state honored".
  it("renders the provider dropdown from the `providers` prop, including a Server default option and a disabled entry for an unconfigured provider", async () => {
    const providers: ProviderListState = {
      status: "loaded",
      providers: [
        { name: "gemini", label: "Gemini", configured: true },
        { name: "cli-agent", label: "CLI agent (codex)", configured: false },
      ],
    };

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <SettingsForm
            values={DEFAULT_VALUES}
            onChange={vi.fn()}
            baseSystemPrompt={LOADED_BASE_PROMPT}
            providers={providers}
            providerNote={null}
          localServerLogPath={null}
          />,
        );
      });

      const select = container.querySelector<HTMLSelectElement>("select")!;
      const options = Array.from(select.options);
      expect(options.map((o) => o.value)).toEqual(["", "gemini", "cli-agent"]);
      expect(options[0]?.textContent).toBe("Server default");

      const unconfigured = options.find((o) => o.value === "cli-agent")!;
      expect(unconfigured.disabled).toBe(true);
      expect(unconfigured.textContent).toContain("not found on server host");

      const configured = options.find((o) => o.value === "gemini")!;
      expect(configured.disabled).toBe(false);
    });
  });

  // CLIENT-200 acceptance: "renders with fallback options when the server is
  // unreachable" -- the caller (view/SettingsTab.tsx) hands down whatever
  // list it resolved (live or fallback); this form has no opinion on which.
  it("renders whatever provider list it's given, including a caller-resolved offline fallback", async () => {
    const fallback: ProviderListState = {
      status: "loaded",
      providers: [
        { name: "gemini", label: "Gemini", configured: true },
        { name: "claude", label: "Claude", configured: true },
      ],
    };

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <SettingsForm
            values={DEFAULT_VALUES}
            onChange={vi.fn()}
            baseSystemPrompt={LOADED_BASE_PROMPT}
            providers={fallback}
            providerNote={null}
          localServerLogPath={null}
          />,
        );
      });

      const select = container.querySelector<HTMLSelectElement>("select")!;
      expect(Array.from(select.options).map((o) => o.value)).toEqual(["", "gemini", "claude"]);
    });
  });

  it("selecting Server default commits an empty provider preference", async () => {
    const onChange = vi.fn();
    const values = { ...DEFAULT_VALUES, provider: "claude" };

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <SettingsForm
            values={values}
            onChange={onChange}
            baseSystemPrompt={LOADED_BASE_PROMPT}
            providers={LOADED_PROVIDERS}
            providerNote={null}
          localServerLogPath={null}
          />,
        );
      });

      const select = container.querySelector<HTMLSelectElement>("select")!;
      await act(async () => {
        select.value = "";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });

      expect(onChange).toHaveBeenCalledWith({ ...values, provider: "" });
    });
  });

  // CLIENT-200 acceptance: "A stale stored provider name degrades to server
  // default with a visible note".
  it("shows the caller-provided stale-provider note near the Provider row", async () => {
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <SettingsForm
            values={DEFAULT_VALUES}
            onChange={vi.fn()}
            baseSystemPrompt={LOADED_BASE_PROMPT}
            providers={LOADED_PROVIDERS}
            providerNote={'"cli-agent" is no longer available on this server -- using the server default instead.'}
          localServerLogPath={null}
          />,
        );
      });

      expect(container.querySelector('[role="note"]')?.textContent).toBe(
        '"cli-agent" is no longer available on this server -- using the server default instead.',
      );
    });
  });

  it("renders no note when there is nothing stale", async () => {
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <SettingsForm
            values={DEFAULT_VALUES}
            onChange={vi.fn()}
            baseSystemPrompt={LOADED_BASE_PROMPT}
            providers={LOADED_PROVIDERS}
            providerNote={null}
            localServerLogPath={null}
          />,
        );
      });

      // Scoped to the Connection section -- the Local Server section always
      // renders its own note (log path or "unavailable on this platform",
      // CLIENT-210), so a page-wide `[role="note"]` query would no longer
      // assert what this test is actually about (no *stale-provider* note).
      const connectionSection = Array.from(container.querySelectorAll(".marble-settings-section")).find((el) =>
        el.querySelector(".marble-settings-section__heading")?.textContent?.includes("Connection"),
      )!;
      expect(connectionSection.querySelector('[role="note"]')).toBeNull();
    });
  });

  it("commits an empty threshold override as null (defer to server default)", async () => {
    const onChange = vi.fn();
    const values = { ...DEFAULT_VALUES, canvasFullSnapshotThresholdOverride: 25 };

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={values} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const thresholdInput = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="number"]')).find(
        (el) => el.value === "25",
      )!;
      setInputValue(thresholdInput, "");
      await act(async () => {
        thresholdInput.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });

      expect(onChange).toHaveBeenCalledWith({ ...values, canvasFullSnapshotThresholdOverride: null });
    });
  });

  it("commits an edited review grace period as a number on blur", async () => {
    const onChange = vi.fn();

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={DEFAULT_VALUES} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const graceInput = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="number"]')).find(
        (el) => el.value === "2",
      )!;
      setInputValue(graceInput, "5");
      await act(async () => {
        graceInput.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });

      expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_VALUES, reviewGraceDays: 5 });
    });
  });

  it("commits Reduce Motion immediately on toggle", async () => {
    const onChange = vi.fn();

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={DEFAULT_VALUES} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const checkbox = Array.from(container.querySelectorAll('input[type="checkbox"]')).find((el) =>
        el.parentElement?.textContent?.includes("Reduce motion"),
      ) as HTMLInputElement;

      await act(async () => {
        checkbox.click();
      });

      expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_VALUES, reduceMotion: true });
    });
  });

  it("commits the double-click-creates-card toggle immediately (CLIENT-094)", async () => {
    const onChange = vi.fn();

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={DEFAULT_VALUES} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const checkbox = Array.from(container.querySelectorAll('input[type="checkbox"]')).find((el) =>
        el.parentElement?.textContent?.includes("Double-click empty canvas creates a new card"),
      ) as HTMLInputElement;

      await act(async () => {
        checkbox.click();
      });

      expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_VALUES, doubleClickCreatesCard: false });
    });
  });

  it("commits an edited Gemini API key on blur, rendered as a password field (CLIENT-215)", async () => {
    const onChange = vi.fn();

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={DEFAULT_VALUES} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const input = container.querySelector<HTMLInputElement>('input[type="password"]')!;
      expect(input).not.toBeNull();
      setInputValue(input, "test-gemini-key");
      await act(async () => {
        input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });

      expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_VALUES, geminiApiKey: "test-gemini-key" });
    });
  });

  it("initializes the Gemini API key field from the current value", async () => {
    const values = { ...DEFAULT_VALUES, geminiApiKey: "existing-key" };

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={values} onChange={vi.fn()} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const input = container.querySelector<HTMLInputElement>('input[type="password"]')!;
      expect(input.value).toBe("existing-key");
    });
  });

  it("commits an edited Claude CLI path override on blur (CLIENT-216)", async () => {
    const onChange = vi.fn();

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={DEFAULT_VALUES} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const input = findRowInput(container, "Claude CLI path");
      setInputValue(input, "/opt/homebrew/bin/claude");
      await act(async () => {
        input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });

      expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_VALUES, claudeCliPath: "/opt/homebrew/bin/claude" });
    });
  });

  it("commits an edited Codex CLI path override on blur (CLIENT-216)", async () => {
    const onChange = vi.fn();

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={DEFAULT_VALUES} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const input = findRowInput(container, "Codex CLI path");
      setInputValue(input, "/opt/homebrew/bin/codex");
      await act(async () => {
        input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });

      expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_VALUES, codexCliPath: "/opt/homebrew/bin/codex" });
    });
  });

  it("initializes the CLI path override fields from the current values (CLIENT-216)", async () => {
    const values = { ...DEFAULT_VALUES, claudeCliPath: "/custom/claude", codexCliPath: "/custom/codex" };

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={values} onChange={vi.fn()} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      expect(findRowInput(container, "Claude CLI path").value).toBe("/custom/claude");
      expect(findRowInput(container, "Codex CLI path").value).toBe("/custom/codex");
    });
  });

  it("renders grouped sections with headings (acceptance: not one run-together block)", async () => {
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={DEFAULT_VALUES} onChange={vi.fn()} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const headings = Array.from(container.querySelectorAll(".marble-settings-section__heading")).map(
        (h) => h.textContent,
      );
      expect(headings).toEqual(["Connection", "Review", "Canvas", "Local Server", "Chat", "Appearance", "System Prompt"]);
      expect(container.querySelectorAll(".marble-settings-section").length).toBe(headings.length);
    });
  });

  it("commits 'remove chat session when its canvas is deleted' immediately on toggle (CHAT-012)", async () => {
    const onChange = vi.fn();

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={DEFAULT_VALUES} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const checkbox = Array.from(container.querySelectorAll('input[type="checkbox"]')).find((el) =>
        el.parentElement?.textContent?.includes("Remove chat session when its canvas is deleted"),
      ) as HTMLInputElement;

      await act(async () => {
        checkbox.click();
      });

      expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_VALUES, removeChatSessionOnCanvasDelete: true });
    });
  });

  it("initializes the System Prompt field from the current override and commits an edit on blur (CLIENT-043)", async () => {
    const onChange = vi.fn();
    const values = { ...DEFAULT_VALUES, systemPromptOverride: "Prefer fewer, denser cards." };

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={values} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
      expect(textarea.value).toBe("Prefer fewer, denser cards.");

      setTextareaValue(textarea, "Prefer fewer, denser cards. Use British spelling.");
      await act(async () => {
        textarea.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });

      expect(onChange).toHaveBeenCalledWith({
        ...values,
        systemPromptOverride: "Prefer fewer, denser cards. Use British spelling.",
      });
    });
  });

  // project-owner decision 2026-07-25: a placeholder-only example read as if
  // the field already held real, active instructions when it didn't --
  // SettingsForm now renders exactly whatever `values.systemPromptOverride`
  // it's given, with no placeholder fallback of its own. Seeding a fresh
  // install with real starter text is storage/systemPrompt.ts's
  // `loadSystemPromptOverride`'s job (systemPrompt.test.ts), not this
  // display component's.
  it("renders the override field's value verbatim, with no placeholder fallback (CLIENT-161)", async () => {
    const onChange = vi.fn();

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={DEFAULT_VALUES} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
      expect(textarea.value).toBe("");
      expect(textarea.placeholder).toBe("");

      setTextareaValue(textarea, "Be concise.");
      await act(async () => {
        textarea.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });

      expect(textarea.value).toBe("Be concise.");
      expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_VALUES, systemPromptOverride: "Be concise." });
    });
  });

  it("shows a non-empty override's real value in the field", async () => {
    const onChange = vi.fn();
    const values = { ...DEFAULT_VALUES, systemPromptOverride: "Prefer fewer, denser cards." };

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={values} onChange={onChange} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
      expect(textarea.value).toBe("Prefer fewer, denser cards.");
    });
  });

  // CLIENT-206 acceptance: "With GET /providers mocked to fail, the dropdown
  // still offers claude-cli/codex-cli (component-tested)". The caller
  // (view/SettingsTab.tsx) hands down providersService.ts's FALLBACK_PROVIDERS
  // verbatim in that case, so rendering with it directly pins the behavior.
  it("offers claude-cli/codex-cli when rendered with the offline fallback provider list", async () => {
    const fallback: ProviderListState = { status: "loaded", providers: FALLBACK_PROVIDERS };

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <SettingsForm values={DEFAULT_VALUES} onChange={vi.fn()} baseSystemPrompt={LOADED_BASE_PROMPT} providers={fallback} providerNote={null} localServerLogPath={null} />,
        );
      });

      const select = container.querySelector<HTMLSelectElement>("select")!;
      const values = Array.from(select.options).map((o) => o.value);
      expect(values).toContain("claude-cli");
      expect(values).toContain("codex-cli");
    });
  });

  // CLIENT-206 acceptance: "A disabled CLI provider option renders its
  // install_hint/login_command text, not just a bare disabled state."
  it("renders a disabled CLI provider's install_hint/login_command instead of a bare 'not found' state", async () => {
    const providers: ProviderListState = {
      status: "loaded",
      providers: [
        { name: "gemini", label: "Gemini", configured: true },
        {
          name: "claude-cli",
          label: "CLI agent (claude)",
          configured: false,
          install_hint: "Install Claude Code",
          login_command: "claude login",
        } satisfies ProviderOption,
      ],
    };

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <SettingsForm values={DEFAULT_VALUES} onChange={vi.fn()} baseSystemPrompt={LOADED_BASE_PROMPT} providers={providers} providerNote={null} localServerLogPath={null} />,
        );
      });

      const select = container.querySelector<HTMLSelectElement>("select")!;
      const option = Array.from(select.options).find((o) => o.value === "claude-cli")!;
      expect(option.disabled).toBe(true);
      expect(option.textContent).toContain("Install Claude Code");
      expect(option.textContent).toContain("claude login");
    });
  });

  // CLIENT-206 acceptance: "Selecting a CLI provider shows the 'no API key
  // needed' helper text."
  it("shows a 'no API key needed' helper note once a configured CLI provider is selected", async () => {
    const providers: ProviderListState = {
      status: "loaded",
      providers: [
        { name: "gemini", label: "Gemini", configured: true },
        {
          name: "claude-cli",
          label: "CLI agent (claude)",
          configured: true,
          install_hint: "Install Claude Code",
          login_command: "claude login",
        } satisfies ProviderOption,
      ],
    };

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <SettingsForm values={DEFAULT_VALUES} onChange={vi.fn()} baseSystemPrompt={LOADED_BASE_PROMPT} providers={providers} providerNote={null} localServerLogPath={null} />,
        );
      });

      expect(container.textContent).not.toMatch(/no API key needed/i);

      const select = container.querySelector<HTMLSelectElement>("select")!;
      await act(async () => {
        select.value = "claude-cli";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });

      expect(container.textContent).toMatch(/no API key needed/i);
      expect(container.textContent).toContain("CLI agent (claude)");
    });
  });

  it("shows no CLI helper note for a selected API-key provider", async () => {
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <SettingsForm values={DEFAULT_VALUES} onChange={vi.fn()} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />,
        );
      });

      expect(container.textContent).not.toMatch(/no API key needed/i);
    });
  });

  it("shows the read-only Base System Prompt above the override field once loaded (CLIENT-155)", async () => {
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(<SettingsForm values={DEFAULT_VALUES} onChange={vi.fn()} baseSystemPrompt={LOADED_BASE_PROMPT} providers={LOADED_PROVIDERS} providerNote={null} localServerLogPath={null} />);
      });

      const basePrompt = container.querySelector(".marble-settings-form__base-system-prompt")!;
      expect(basePrompt.textContent).toBe("You are Marble's AI.");
      // Only one <textarea> exists (the editable override) -- the Base block
      // renders as a non-form element, never a second textarea a test (or a
      // screen reader) could mistake for something editable.
      expect(container.querySelectorAll("textarea").length).toBe(1);
    });
  });

  it("shows a loading state for the Base System Prompt without blocking the override field (CLIENT-155)", async () => {
    const onChange = vi.fn();

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <SettingsForm
            values={DEFAULT_VALUES}
            onChange={onChange}
            baseSystemPrompt={{ status: "loading" }}
            providers={LOADED_PROVIDERS}
            providerNote={null}
          localServerLogPath={null}
          />,
        );
      });

      expect(container.querySelector(".marble-settings-form__base-system-prompt")).toBeNull();
      expect(container.textContent).toMatch(/loading/i);

      // The override textarea is still there and still editable while the
      // Base System Prompt fetch is pending.
      const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
      setTextareaValue(textarea, "Be concise.");
      await act(async () => {
        textarea.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });
      expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_VALUES, systemPromptOverride: "Be concise." });
    });
  });

  it("shows an error state for the Base System Prompt without blocking the override field (CLIENT-155)", async () => {
    const onChange = vi.fn();

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <SettingsForm
            values={DEFAULT_VALUES}
            onChange={onChange}
            baseSystemPrompt={{ status: "error", message: "Log in to view the Base System Prompt." }}
            providers={LOADED_PROVIDERS}
            providerNote={null}
          localServerLogPath={null}
          />,
        );
      });

      expect(container.querySelector(".marble-settings-form__base-system-prompt")).toBeNull();
      expect(container.textContent).toContain("Log in to view the Base System Prompt.");

      const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
      setTextareaValue(textarea, "Be concise.");
      await act(async () => {
        textarea.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });
      expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_VALUES, systemPromptOverride: "Be concise." });
    });
  });
});
