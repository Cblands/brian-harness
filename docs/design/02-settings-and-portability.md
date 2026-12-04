# Addendum 2026-09-28: Phase 1.5 — Settings page and portability

_Written 2026-09-28._

Two requirements added after Phase 1 shipped. Do these before Phase 2.

## Requirement
1. A single **Settings** page where the user can add/remove/edit **providers, models, and
   accounts** (accounts exist; models are edit-only; providers are a hardcoded enum).
2. **Nothing user-specific in the app.** Anyone must be able to install it and set up their
   own credentials. Phase 1 source is already clean of personal references; make that a
   property of the design, not luck.

## Design
- **Providers become data.** New table
  `providers(id TEXT PK, label, family TEXT CHECK IN ('anthropic','openai'), base_url TEXT,
  builtin INTEGER, enabled INTEGER)`. Seed two builtin rows: `anthropic` (family anthropic)
  and `openai` (family openai). Users add e.g. OpenRouter / Groq / Ollama / Azure as
  `family='openai'` with a base URL, or an Anthropic-compatible proxy as `family='anthropic'`.
  `Provider` in `src/shared/types.ts` becomes `string` (provider id); `family` drives
  backend selection (`backendIdFor(family, kind)`). CLI (`kind='cli'`) accounts are only
  valid on the two builtin providers. `accounts.provider` and `models.provider` drop their
  CHECK constraints and reference `providers.id` (migration: existing values already match).
  `AccountConfig.baseUrl` stays as a per-account override; provider `base_url` is the default.
  `models:refresh` works for any provider (`/v1/models` on both families) and inserts with
  `source='api'`.
- **Models CRUD.** Add `models:create` (id, providerId, displayName, prices, contextWindow;
  `source='user'`), `models:delete` (allowed for any source; `messages.model_id` keeps the
  string, usage history unaffected), and `models:update` gains `displayName`,
  `contextWindow`, `enabled`. Disabled models hide from pickers but keep pricing history.
- **Settings view.** Replace the `Accounts` nav entry with `Settings` containing tabs:
  *Providers* (list, add, edit base URL, enable/disable, delete when no accounts/models),
  *Models* (move the Prices table from Usage here; add row, delete, refresh from provider),
  *Accounts* (existing `AccountsView`, grouped by provider), *General* (theme, cheap-tier
  model, embedding account, data directory shown read-only, "Open data folder").
  Usage keeps a link "Edit prices → Settings › Models".
- **Portability.**
  - `package.json` `author` → generic (a contributors line, not a person); no personal defaults
    anywhere; all paths via `app.getPath('userData')` / `os.homedir()` (already the case).
  - **First-run onboarding**: when no accounts exist, Inbox shows a setup card linking to
    Settings › Accounts with the three paths (API key, isolated CLI login, existing CLI
    login) and a CLI availability check (`claude`, `codex` on PATH, with install hints).
  - **Config export/import** (Settings › General): JSON of providers, models, personas,
    accounts *without secrets or config dirs*; import merges by id. Lets a teammate start
    from someone's model/price/persona setup.
  - **Packaging**: add `electron-builder` with `npm run dist` producing an unsigned
    arm64/x64 `.dmg`; README gets an "Install" section for non-developers. Signing/notarizing
    deferred until sharing outside the team.

## Verify
- Add an OpenAI-compatible provider with a base URL, an API-key account on it, and a
  user-created model; send a turn; usage is priced from the user-entered rates.
- Delete a model referenced by past messages: Usage totals unchanged, picker no longer lists it.
- Delete a provider with accounts: refused with a clear message; after removing them: succeeds.
- `HARNESS_USER_DATA=$(mktemp -d) npm start`: app opens on the setup card, no accounts,
  no personal strings anywhere (`test/portability.test.ts` passes).
- Export config, wipe profile, import: providers/models/personas restored, accounts listed
  as "needs credentials".
- `npm run dist` yields a `.dmg` that launches on a second user account on this Mac.
