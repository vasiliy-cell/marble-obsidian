import { describe, expect, it, vi } from "vitest";
import { fetchProviderOptions, FALLBACK_PROVIDERS, resolveStoredProvider } from "./providersService.js";

describe("fetchProviderOptions (CLIENT-200)", () => {
  it("returns the live GET /providers response, marked live", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          default: "gemini",
          providers: [
            { name: "gemini", label: "Gemini", configured: true },
            { name: "cli-agent", label: "CLI agent (claude)", configured: false },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchProviderOptions(null, "http://127.0.0.1:8000")).resolves.toEqual({
      default: "gemini",
      providers: [
        { name: "gemini", label: "Gemini", configured: true },
        { name: "cli-agent", label: "CLI agent (claude)", configured: false },
      ],
      live: true,
    });

    vi.unstubAllGlobals();
  });

  it("degrades to the static fallback list, marked not live, when the server is unreachable (acceptance: Settings must still render offline)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    );

    await expect(fetchProviderOptions(null, "http://127.0.0.1:8000")).resolves.toEqual({
      default: "gemini",
      providers: FALLBACK_PROVIDERS,
      live: false,
    });

    vi.unstubAllGlobals();
  });

  it("degrades to the static fallback list on a non-2xx response too", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 500 })));

    await expect(fetchProviderOptions(null, "http://127.0.0.1:8000")).resolves.toEqual({
      default: "gemini",
      providers: FALLBACK_PROVIDERS,
      live: false,
    });

    vi.unstubAllGlobals();
  });

  // CLIENT-206 acceptance: "With GET /providers mocked to fail, the dropdown
  // still offers claude-cli/codex-cli" -- the fallback list is what the
  // dropdown renders in that case, so this pins the fallback list itself.
  // CLIENT-217 (docs/client/Chat.md, "Model & effort selection"): the
  // Composer's Model/Effort selectors read `models`/`default_model`/
  // `effort_levels` straight off the same `GET /providers` response this
  // service already fetches for the Settings dropdown -- pinning that they
  // survive the pass-through, not just `name`/`label`/`configured`.
  it("passes through each provider's models/default_model/effort_levels from a live response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          default: "gemini",
          providers: [
            {
              name: "gemini",
              label: "Gemini",
              configured: true,
              models: [
                { name: "gemini-flash-latest", label: "Gemini Flash" },
                { name: "gemini-pro-latest", label: "Gemini Pro" },
              ],
              default_model: "gemini-flash-latest",
              effort_levels: null,
            },
            {
              name: "claude",
              label: "Claude",
              configured: true,
              models: [
                { name: "claude-sonnet-5", label: "Claude Sonnet 5" },
                { name: "claude-opus-5", label: "Claude Opus 5" },
              ],
              default_model: "claude-sonnet-5",
              effort_levels: ["low", "medium", "high"],
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchProviderOptions(null, "http://127.0.0.1:8000");

    expect(result.providers.find((p) => p.name === "gemini")).toMatchObject({
      models: [
        { name: "gemini-flash-latest", label: "Gemini Flash" },
        { name: "gemini-pro-latest", label: "Gemini Pro" },
      ],
      default_model: "gemini-flash-latest",
      effort_levels: null,
    });
    expect(result.providers.find((p) => p.name === "claude")).toMatchObject({
      models: [
        { name: "claude-sonnet-5", label: "Claude Sonnet 5" },
        { name: "claude-opus-5", label: "Claude Opus 5" },
      ],
      default_model: "claude-sonnet-5",
      effort_levels: ["low", "medium", "high"],
    });

    vi.unstubAllGlobals();
  });

  // The offline fallback can't know a live deployment's real model names, so
  // every entry offers none -- CLIENT-217's Model/Effort selectors then stay
  // hidden entirely rather than showing a guessed/stale list.
  it("gives every offline fallback provider an empty models list and null effort_levels", () => {
    for (const provider of FALLBACK_PROVIDERS) {
      expect(provider.models).toEqual([]);
      expect(provider.default_model).toBeNull();
      expect(provider.effort_levels).toBeNull();
    }
  });

  it("offers claude-cli and codex-cli in the offline fallback list, not just the API-key providers", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    const result = await fetchProviderOptions(null, "http://127.0.0.1:8000");

    expect(result.providers.map((p) => p.name)).toEqual(expect.arrayContaining(["claude-cli", "codex-cli"]));
    const claudeCli = result.providers.find((p) => p.name === "claude-cli")!;
    expect(claudeCli.install_hint).toBe("Install Claude Code");
    expect(claudeCli.login_command).toBe("claude login");
    const codexCli = result.providers.find((p) => p.name === "codex-cli")!;
    expect(codexCli.install_hint).toBe("Install the Codex CLI");
    expect(codexCli.login_command).toBe("codex login");

    vi.unstubAllGlobals();
  });
});

describe("resolveStoredProvider (CLIENT-200)", () => {
  const liveProviders = {
    providers: [
      { name: "gemini", label: "Gemini", configured: true },
      { name: "claude", label: "Claude", configured: true },
    ],
    live: true,
  };

  it("sends no provider field for an unset (empty string) preference", () => {
    expect(resolveStoredProvider("", liveProviders)).toEqual({ provider: null, staleNote: null });
  });

  it("passes through a preference the live list still offers", () => {
    expect(resolveStoredProvider("claude", liveProviders)).toEqual({ provider: "claude", staleNote: null });
  });

  it("degrades a preference the live list no longer offers to the server default, with a visible note", () => {
    const result = resolveStoredProvider("cli-agent", liveProviders);
    expect(result.provider).toBeNull();
    expect(result.staleNote).toMatch(/cli-agent/);
    expect(result.staleNote).toMatch(/server default/i);
  });

  it("trusts a preference unchanged when the list came from the offline fallback (can't confirm it's actually gone)", () => {
    expect(resolveStoredProvider("cli-agent", { providers: FALLBACK_PROVIDERS, live: false })).toEqual({
      provider: "cli-agent",
      staleNote: null,
    });
  });
});
