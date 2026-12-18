// Obsidian PluginSettingTab hosting the Settings page (CLIENT-024/CLIENT-094;
// mounts a React root and nothing else, same pattern as other Modal/Tab
// wrappers in this directory). Registered via `this.addSettingTab` in
// main.ts. CLIENT-205 (docs/client/Client.md, "Login / logout": local-host is
// the only shipped mode, so no login/register/logout UI exists in the plugin
// at all) removed this tab's Account section.
import { App, PluginSettingTab, type Plugin } from "obsidian";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { fetchProviderOptions, resolveStoredProvider } from "../services/providersService.js";
import { fetchSettings, updateSettings } from "../services/settingsService.js";
import { resolveLocalServerLogPath } from "../services/localServerManager.js";
import {
  fetchBaseSystemPrompt,
  fetchSystemPromptOverride,
  updateSystemPromptOverride,
} from "../services/systemPromptService.js";
import { SettingsPage } from "./SettingsPage.js";
import type { BaseSystemPromptState, ProviderListState, SettingsFormValues } from "./SettingsForm.js";

export class MarbleSettingsTab extends PluginSettingTab {
  private root: Root | null = null;

  constructor(
    app: App,
    private readonly plugin: Plugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    this.containerEl.empty();
    this.root = createRoot(this.containerEl);
    void Promise.all([
      fetchSettings(this.app, this.plugin),
      fetchSystemPromptOverride(this.app, this.plugin),
    ]).then(([settings, systemPromptOverride]) => {
      const values: SettingsFormValues = {
        apiBaseUrl: settings.apiBaseUrl,
        provider: settings.provider,
        model: settings.model,
        defaultReviewMode: settings.defaultReviewMode,
        reviewGraceDays: settings.reviewGraceDays,
        canvasFullSnapshotThresholdOverride: settings.canvasFullSnapshotThresholdOverride,
        reduceMotion: settings.reduceMotion,
        removeChatSessionOnCanvasDelete: settings.removeChatSessionOnCanvasDelete,
        doubleClickCreatesCard: settings.doubleClickCreatesCard,
        autoStartLocalServerOnLaunch: settings.autoStartLocalServerOnLaunch,
        geminiApiKey: settings.geminiApiKey,
        claudeCliPath: settings.claudeCliPath,
        codexCliPath: settings.codexCliPath,
        systemPromptOverride,
      };
      const localServerLogPath = resolveLocalServerLogPath(this.app, this.plugin);

      // The Base System Prompt (CLIENT-155, CLIENT-154's GET /ai/system-prompt)
      // and the provider list (CLIENT-200, BACKEND-021's GET /providers) are
      // both fetched separately from -- and don't block -- the render above,
      // so a slow/failed network call never delays showing the rest of the
      // form (acceptance: "doesn't block editing the override"; "Settings
      // must still render offline"). `values`/callbacks below stay
      // referentially the same across renders, so re-rendering SettingsPage
      // here only updates the `baseSystemPrompt`/`providers`/`providerNote`
      // props -- SettingsForm's own internal edit state (view/SettingsForm.tsx's
      // `useState`) isn't reset.
      let baseSystemPrompt: BaseSystemPromptState = { status: "loading" };
      let providers: ProviderListState = { status: "loading" };
      let providerNote: string | null = null;

      const render = (): void => {
        this.root?.render(
          <StrictMode>
            <SettingsPage
              formValues={values}
              onFormChange={(next) => {
                // system_prompt.md is a separate file from settings.json
                // (docs/storage/Storage.md's storage split) -- routed to its
                // own service so it never gets written into settings.json.
                const { systemPromptOverride: nextOverride, ...settingsPatch } = next;
                void updateSettings(this.app, this.plugin, settingsPatch);
                void updateSystemPromptOverride(this.app, this.plugin, nextOverride);
              }}
              baseSystemPrompt={baseSystemPrompt}
              providers={providers}
              providerNote={providerNote}
              localServerLogPath={localServerLogPath}
            />
          </StrictMode>,
        );
      };

      render();
      void fetchBaseSystemPrompt(this.app, this.plugin)
        .then((prompt) => {
          baseSystemPrompt = { status: "loaded", prompt };
          render();
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : "Failed to load the Base System Prompt.";
          baseSystemPrompt = { status: "error", message };
          render();
        });

      // A stored preference naming a provider this deployment no longer
      // offers degrades to the server default rather than being sent as-is
      // (docs/backend/API.md, "Provider selection": an unknown/unconfigured
      // name otherwise fails closed with a 500) -- persisted here, the one
      // place the live provider list is known, so every subsequent `/ai/*`
      // request (which reads settings.json fresh) picks it up automatically.
      void fetchProviderOptions(null, settings.apiBaseUrl).then((result) => {
        const resolved = resolveStoredProvider(settings.provider, result);
        providers = { status: "loaded", providers: result.providers };
        providerNote = resolved.staleNote;
        if (resolved.staleNote) {
          void updateSettings(this.app, this.plugin, { provider: resolved.provider ?? "" });
        }
        render();
      });
    });
  }

  hide(): void {
    this.root?.unmount();
    this.root = null;
  }
}
