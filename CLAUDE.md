# DC Solar KC App

Start every session with `git pull --ff-only` (two developers push to `main`), then read HANDOFF.md — its **START HERE** section is the current state; the dated paragraphs above it are the change log — and PLAN.md (roadmap). The Expo app lives in `app/` — see `app/AGENTS.md` for Expo SDK 57 docs guidance. Verify with `npx tsc --noEmit` + `npx expo export --platform web` (run inside `app/`) before any EAS build or OTA. A JS change is not shipped until BOTH `git push` (web) and `eas update` (phones) have run; the current OTA runtime is in START HERE.

On Devon's Windows PC the repo lives at `C:\Durbin Enterprises\DC Solar KC\20 Projects\App\DC-Solar-IOS-App` — never move it or `node_modules` under OneDrive (Files-On-Demand breaks Metro).

**Obsidian vault (since 2026-12-15):** the repo sits inside Devon's Obsidian vault `C:\Durbin Enterprises\DC Solar KC` (website repo at `20 Projects\Website\dcsolarkc`, secrets at `80 Secrets`). Read the vault's `AGENTS.md` and `_Claude/MEMORY.md` for business context. After every push, append a line to `_Claude/Sessions/YYYY-MM-DD.md` in the vault (repo, commit, what changed). Keep `node_modules`/build folders excluded from Obsidian Sync.

**EAS from a cloud session (or any machine not logged in to Expo):** an Expo access token ("claude", owner of `durby` / `dc-solar`) is in `C:\Durbin Enterprises\DC Solar KC\80 Secrets\expo-token.txt`. Read it on Devon's PC and pass it as `EXPO_TOKEN=… npx eas-cli …` — never commit it. Before `expo export` / `eas update` from a fresh clone, run `eas env:pull --environment production` in `app/` (writes the gitignored `.env.local`; without it the export fails "supabaseUrl is required").

## Database changes

Migrations go in `supabase/migrations/`, and **you apply them yourself** — Devon no longer pastes them by hand (changed 2026-08-07). Use the Supabase Management API with the personal access token — Mac: `~/Desktop/DC Solar LLC/secrets/supabase-access-token.txt`; Devon's Windows PC: `C:\Durbin Enterprises\DC Solar KC\80 Secrets\supabase-access-token.txt` (pass it to `scripts\db\query.ps1 -TokenFile …`); Carson's PC: `C:\Users\carso\Desktop\DC Solar LLC\secrets\`. The file documents the exact call:

```
POST https://api.supabase.com/v1/projects/kjamxfezsathrsbztiln/database/query
Authorization: Bearer <token>     body: {"query": "<sql>"}
```

The service-role key in `secrets/supabase-service-role-keys.txt` is for data reads/writes through `@supabase/supabase-js`; it cannot run DDL. Neither file lives in a git repo — never copy a key into one.

Still write the migration to `supabase/migrations/` before running it, so the schema keeps a history. Make them idempotent and wrap them in `begin` / `commit`.

**Verify RLS by simulating the user, not by reading the policy.** `finance_entries` once leaked every money row — $56,617 of payments plus pay rates — to four viewer accounts, and the policies looked reasonable. Postgres ORs permissive policies together, so one broad policy silently defeats every narrow one. Prove it instead:

```sql
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"someone@example.com","role":"authenticated"}';
select count(*) from public.finance_entries;
rollback;
```

Check both directions — that the right person gains access, *and* that everyone else still has none. Wrap any probe that writes in `begin` / `rollback`.
