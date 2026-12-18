# Billing

Version: MVP v1

There are two different things people call "billing." They must not be confused, because one is deferred and the other is not.

| Concern        | What it is                                              | MVP?                    |
|----------------|--------------------------------------------------------|-------------------------|
| **Usage gate** | "Can this AI request run?" → yes / no                  | **Yes — stub required** |
| **Real billing**| Payment provider, subscriptions, invoices, webhooks, tax | **No — deferred**    |

## Deployment model (project-owner decision 2026-08-23, supersedes 2026-08-22)

Marble launches as a **free, self-hosted (local-host) product**: the user runs `apps/server` themselves and supplies their own LLM API key or CLI agent (`.env`'s `GEMINI_API_KEY`; `backend/API.md`; `BACKEND-020`) — there is no company-hosted server at launch. The 2026-08-22 decision kept auth/the usage gate active even in local-host, reasoning it protects the user from their own runaway loop; the project owner overrode that 2026-08-23: it's the user's own key and their own problem if they burn through it, Marble has no business requiring login or metering a single self-hosted user. **Local-host's default mode has no login/registration and no usage gate** — `MARBLE_REQUIRE_AUTH` (unset/false by default, `apps/server/src/marble_server/auth.py`) governs both, together, since they're the same "do we police this user" decision:

- `get_current_user` (`auth.py`) skips the `Authorization: Bearer <token>` requirement entirely and runs every request as a single auto-provisioned local user (`LOCAL_USER_EMAIL`), created transparently on first use. `/auth/register` and `/auth/login` still exist but are inert in this mode (CLIENT-242: they return a clean `404`, as if unmounted) — nothing requires or benefits from calling them.
- `get_usage_gate` (`ai_router.py`) returns `UnlimitedUsageGate` (below) instead of `DailyCounterUsageGate` — no daily cap, no `UsageRecord` rows written.

A company-hosted paid tier (rent a server, run AI centrally, users pay to skip running their own backend) is planned as a later **addition**, not a replacement — the free local-host path stays available permanently. **Project-owner decision 2026-09-10, restated explicitly for the record: Marble ships fully free and local-first now; the paid/hosted tier only gets built out later, contingent on the free version actually gaining real traction — it is not a near-term roadmap item.** That tier, whenever it happens, is the one scenario `MARBLE_REQUIRE_AUTH=true` is for: it switches both `get_current_user` and `get_usage_gate` back to their original Bearer-token-required, real-counter behavior, protecting the *company's* shared budget instead of a self-hoster's own. The JWT/`User`/`UsageRecord` machinery is untouched either way — only whether it's *required* changes, so flipping the flag is the whole migration. An architect review on this same date confirmed this isolation already holds cleanly today (a single env flag gates two DI seams) and recommended a freeze on new billing/auth-hardening work until traction — see `CLIENT-241`/`CLIENT-242` for the two small, low-priority cleanups that review did surface (stale config-table doc drift; unreachable `/auth/*` routes 500ing on a default local install instead of failing cleanly).

## The usage gate's two shapes

The AI Service asks Billing exactly one question before running a request:

```
AI Service → Billing.canExecute(userId) → true | false
```

**`UnlimitedUsageGate` — local-host's default (`MARBLE_REQUIRE_AUTH` unset/false).**
```
canExecute(userId) → true   // always; recordUsage is a no-op
```
No shared budget to protect, so this is not a stopgap — it's the correct steady-state for a single self-hosted user, not something to "upgrade" away from later.

**`DailyCounterUsageGate` — the hosted-tier shape (`MARBLE_REQUIRE_AUTH=true`).**
Count AI requests per user per day against a fixed cap; reset daily.
```
canExecute(userId):
    count = requests_today(userId)
    return count < DAILY_LIMIT
```
Storage: `UsageRecord` rows in the existing Postgres users store (`storage/Storage.md`). No provider, no invoices, no webhooks. `DAILY_LIMIT` is env-configurable (`MARBLE_DAILY_LIMIT`) — a future shared hosted tier would tune this independently of any self-hosted default.

Both implement the **same interface**, so which one runs is a single dependency-injection switch (`ai_router.get_usage_gate`), never a rewrite.

## Interface contract (stable across all versions)

```ts
interface UsageGate {
  canExecute(userId: string): Promise<boolean>
  recordUsage(userId: string, meta: { model: string; tokens: number }): Promise<void>
}
```

`recordUsage` is a no-op in `UnlimitedUsageGate`. Keeping the signature stable now means the migration to real billing is additive, never a rewrite. On `canExecute → false`, the API returns `429` (`backend/API.md`).

## What is deliberately NOT in MVP

- Payment provider integration (Lemon Squeezy is the current assumption — **revisit only when this doc is expanded**, not before).
- Subscriptions, tiers, quotas beyond a flat daily cap.
- Invoices, receipts, refunds.
- `POST /billing/webhook`, `GET /billing` (may exist as stubs returning static data, but carry no real logic in MVP).
- Anything touching tax, VAT, or legal obligations.

## When real billing arrives (post-MVP)

Expand this document with: chosen provider, subscription tiers, quota model, webhook handling, and the reconciliation between provider state and the local `UsageGate`. Until then, the interface above is the only contract the rest of the system depends on — the AI Service never learns whether it's talking to a stub or a real billing system.
