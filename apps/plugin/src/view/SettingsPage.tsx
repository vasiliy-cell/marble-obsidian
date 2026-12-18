// The Settings tab's top-level presentation (CLIENT-094, docs/client/
// Client.md, "Settings"): composes settings.json's form (view/SettingsForm.tsx)
// as grouped sections sharing one spacing system. Pure presentation -- the
// actual settings.json calls are injected by the caller (view/SettingsTab.tsx),
// same as SettingsForm.tsx does (docs/client/Client.md: "everything goes
// through services"). CLIENT-205 (docs/client/Client.md, "Login / logout":
// local-host is the only shipped mode, so no login/register/logout UI exists
// in the plugin at all) removed this page's Account section.
import { SettingsForm, type BaseSystemPromptState, type ProviderListState, type SettingsFormValues } from "./SettingsForm.js";

export interface SettingsPageProps {
  formValues: SettingsFormValues;
  onFormChange: (next: SettingsFormValues) => void;
  /** The read-only Base System Prompt fetch's state (CLIENT-155), passed
   * through to SettingsForm.tsx untouched. */
  baseSystemPrompt: BaseSystemPromptState;
  /** The provider dropdown's options (CLIENT-200), passed through to
   * SettingsForm.tsx untouched. */
  providers: ProviderListState;
  /** A stale-stored-provider note (CLIENT-200), passed through to
   * SettingsForm.tsx untouched. */
  providerNote: string | null;
  /** The local server's log file path (CLIENT-210), passed through to
   * SettingsForm.tsx untouched. */
  localServerLogPath: string | null;
}

export function SettingsPage({
  formValues,
  onFormChange,
  baseSystemPrompt,
  providers,
  providerNote,
  localServerLogPath,
}: SettingsPageProps): React.JSX.Element {
  return (
    <div className="marble-settings-page">
      <SettingsForm
        values={formValues}
        onChange={onFormChange}
        baseSystemPrompt={baseSystemPrompt}
        providers={providers}
        providerNote={providerNote}
        localServerLogPath={localServerLogPath}
      />
    </div>
  );
}
