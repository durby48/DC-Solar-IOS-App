# DC Solar connector for Claude (remote MCP server)

Lets Devon ask Claude about DC Solar on his own Claude account: on claude.ai, in the
desktop app, and in the iPhone app, including voice mode. Examples: "what's on the schedule
this week?", "who owes us money?", "how are the books this year?", "pull up Cromwell",
"add a note to DC-26045 that the roofer pushed to Thursday".

- **Connector URL:** `https://kjamxfezsathrsbztiln.supabase.co/functions/v1/mcp`
- **Client ID / client secret:** none. Leave them blank, because Claude registers itself.
- Code: `supabase/functions/mcp/index.ts` (imports the QuickBooks helpers from `qbo-books`).
  Tables: `supabase/migrations/2026-12-07_mcp_connector.sql`.

## Add it (once, on a computer or in a browser)

Custom connectors are added on claude.ai or in Claude Desktop. The iPhone app then
picks them up from your account.

1. Go to **claude.ai** → **Settings** (or **Customize**) → **Connectors** → **+ Add** →
   **Add custom connector**.
2. Name: `DC Solar`. URL: `https://kjamxfezsathrsbztiln.supabase.co/functions/v1/mcp`.
   Don't change anything under advanced / OAuth settings: no client ID and no secret.
   **Add**.
3. Click **Connect**. A sign-in window opens, and your browser shows its own small
   **sign-in box** (an HTTP sign-in prompt, not a web page). Enter the **same email and
   password you use in the DC Solar app** (`devonsd311@gmail.com`).
   - If you have turned on 2FA in the app (Menu → Security & 2FA), a second box appears.
     Type anything as the user name and your **6-digit authenticator code** as the password.
   - Only **owner / operator** accounts can connect. Crew, sales and customer logins are
     sent back to Claude with "access denied".
   - Five wrong passwords in 15 minutes lock that email out of this sign-in for 15 minutes.
4. The window closes and DC Solar shows as connected. In a chat, open the **+ / tools**
   menu and make sure DC Solar is switched on.

Why a browser box and not a nice page: Supabase will not serve web pages from
`*.supabase.co` unless the project buys the custom-domain add-on. We checked: `text/html`
comes back as plain text with a sandbox policy. The box is the browser's built-in
password prompt. The password goes over HTTPS to the function, which passes it straight to
Supabase Auth and never stores it. A nicer branded page is possible later on
app.dcsolarkc.com (see "Later" below).

## Use it on the iPhone (voice mode)

1. Update the Claude app and sign in with the same Claude account.
2. In a new chat, tap **+** → **Connectors** (or the tools icon) and check that **DC Solar**
   is on.
3. Tap the **voice** button (the waveform icon next to the send button) and talk, for example:
   "Using DC Solar, what jobs do we have tomorrow and who's on them?"
4. Claude asks permission the first time it uses a DC Solar tool. Choose "Always allow" for
   the read tools if you like. Before it adds a note or task it reads the note or task back
   for a yes.

Anthropic's voice-mode help says connected tools work in voice mode the same way they do in
text chat. The examples it names are Google and Slack connectors. A custom connector in
voice mode has not been seen working yet, so try it once. If DC Solar doesn't respond in
voice mode, it will still work in a typed chat on the phone.

## Jarvis in the DC Solar app

Jarvis (admins only) is the in-app front door to Claude. It does **not** call the
Anthropic API or any server (the `assistant` edge function is no longer used). It only
captures what you say and hands it to the Claude app:

1. **Hold the mic** — the floating mic (bottom right, any screen) or the big one on the
   Jarvis screen (Home → Jarvis, or Systems hub). iPhone speech recognition shows your words
   live; let go and they land in Jarvis's text box, which you can edit. On the web, type.
   Or tap a quick prompt ("What's on the schedule this week?", "Who owes us money?", …).
2. **Ask Claude** — copies the text and opens the Claude app (`claude://`; if it isn't
   installed, claude.ai/new in Safari). Paste and send. The DC Solar connector gives Claude
   the business data. For a spoken back-and-forth, tap Claude's voice button there.
3. **Send to Claude Code (this app's project)** — opens a new Claude Code session prefilled
   with "From Devon via DC Solar app Jarvis: …" on the `durby48/DC-Solar-IOS-App` repo
   (`claude://code/new?q=…&repo=…`, fallback https://claude.ai/code/new?…). Use it for app
   changes and builds.

If a customer, lead or job is open when you start, Jarvis adds "(Open record: /crm/<id>)"
(you can untick it). Jarvis only speaks short confirmations ("Sending to Claude"); the voice,
speed and on/off are under the sliders icon on the Jarvis screen. Links:
support.claude.com/en/articles/14898120 (mobile URL scheme).

**Fastest voice path without the DC Solar app:** add the Claude widget to the iPhone Home
Screen (support.claude.com/en/articles/10263469, iOS 18+). Its mic button opens Claude in
dictation mode. Touch and hold the Home Screen → Edit → Add Widget → search "Claude" →
Add Widget → Done.

## What Claude can do

| Tool | What it does |
|---|---|
| `search_crm` | Finds customers, leads, contacts and jobs by name, phone, email, street or DC-26xxx |
| `get_customer` | Contact info, plan, contacts, every job with its money, open tasks, notes, latest texts |
| `get_job` | Stage, address, customer, work days, crew, estimate/invoiced/paid/expenses/balance, documents |
| `list_schedule` | Job work days (with crew), sales appointments and tasks due in a date range (≤ 62 days) |
| `list_open_invoices` | Who owes money. Uses the same rule as the Financials "Outstanding" tile, plus any other unpaid job |
| `financial_snapshot` | QuickBooks P&L, bank, A/R, liabilities, by month, plus the sale-value estimate (falls back to the app ledger) |
| `list_recent_messages` | Latest texts/calls with a customer or lead (read only) |
| `add_note` | Adds a note to a customer / job / lead, ending with "— via Claude" |
| `create_task` | Creates a to-do (optional due date, link, assignee). An assignee gets the normal app notification |
| `get_board_context`, `post_board_briefing`, `save_board_memory`, `list_board_memory`, `quality_check`, `billing_check` | The Boardroom (2026-12-13): the weekday homework reads context and posts each agent's briefing; see `docs/BOARDROOM.md` |

It **cannot** send texts or emails, call anyone, change jobs or stages, or touch money,
invoices or QuickBooks. Every tool call is logged in `mcp_audit`.

## Security design

- The function is its own **OAuth 2.1 authorization server**. It uses authorization code +
  **PKCE S256** only, dynamic client registration, and RFC 9728 protected-resource
  metadata. The issuer is the MCP URL. Discovery documents:
  `…/mcp/.well-known/oauth-protected-resource`, `…/mcp/.well-known/openid-configuration`,
  `…/mcp/.well-known/oauth-authorization-server`.
- Client registration only accepts Claude's callback (`https://claude.ai/api/mcp/auth_callback`,
  `https://claude.com/…`) or loopback (`http://localhost|127.0.0.1:<port>/…`, which Claude
  Code and local testing use). No other site can receive a code.
- Sign-in goes through **Supabase Auth** (password, plus TOTP when it's enrolled). The
  temporary Supabase session is signed out at once. The role check is the same one
  `qbo-books` and `is_company_admin()` use: `employees.role in (owner, operator)` or
  `is_developer`.
- Tokens are random and opaque. Access tokens last **1 hour**. Refresh tokens last
  **30 days**, are rotated on every use, and if an old refresh token is reused after more
  than a minute, the whole connection is revoked. A connection lasts at most **90 days**,
  then you reconnect. Codes last 5 minutes and work once.
- Only SHA-256 hashes are stored, in `mcp_oauth_*` tables with RLS on, **no policies**, and
  all privileges revoked from `anon` and `authenticated`. This was proven by impersonating
  an admin: `permission denied`.
- The role is re-checked on **every** MCP request and every refresh. If someone is demoted,
  banned or deleted, their connection is revoked on its next call.
- Data access uses the service role inside the function, always filtered to the caller's
  company. Customer message text is labelled as data, not instructions, for Claude.

### Revoke / audit

```sql
-- see connections
select id, email, created_at, last_used_at, revoked_at from mcp_oauth_grants order by created_at desc;
-- cut one off (or all: drop the where)
update mcp_oauth_grants set revoked_at = now(), revoked_reason = 'manual' where id = '<id>';
delete from mcp_oauth_tokens where grant_id = '<id>';
-- what Claude did
select at, email, tool, ok, error, args from mcp_audit order by id desc limit 50;
```

Removing the connector in Claude → Settings → Connectors also stops it. Claude then
forgets the tokens, which expire on their own.

## Deploy

```
POST https://api.supabase.com/v1/projects/kjamxfezsathrsbztiln/functions/deploy?slug=mcp
  metadata: {"entrypoint_path":"mcp/index.ts","name":"mcp","verify_jwt":false}
  file: mcp/index.ts          (filename must keep the folder)
  file: qbo-books/index.ts    (imported for financial_snapshot)
```

`verify_jwt` must be **false**, because the function checks its own tokens. Smoke test:
a `POST` with no token returns `401` with a `WWW-Authenticate: Bearer resource_metadata=…`
header, and `GET …/mcp/.well-known/oauth-protected-resource` returns `200`.

## Tested (2026-12-07)

These were tested with the official MCP TypeScript SDK client (1.32.2), using its full
discovery → registration → authorize → token → tools flow:

- Discovery works. The SDK reaches the server through `<issuer>/.well-known/openid-configuration`,
  which is why the document carries a `jwks_uri`.
- Dynamic client registration works.
- The authorize step redirects to the login step. The login step answers the Basic challenge
  with 401. A wrong password gets a re-prompt: Supabase Auth answered `400 invalid_credentials`,
  so the anon key is accepted.
- The code exchange issues tokens, and replaying a code is refused.
- All 9 tools ran against live data as `test-operator`, including real QuickBooks numbers.
  `add_note` and `create_task` worked, and a bad assignee was refused. The test note and
  task were deleted.
- Refresh rotation works, and reusing an old refresh token is refused.
- A forged token gets 401. Registering a non-Claude redirect is refused. A request without
  PKCE is refused.
- **Non-admin refused** two ways. A code minted for `test-crew` is refused at the token
  endpoint. A token for a `test-crew` connection gets 401 and the connection is revoked
  automatically.

**Not yet tested:**

- A successful password sign-in through the real box. Nobody had the test accounts'
  passwords here, so that step was simulated by writing the sign-in result directly.
  The wrong-password path was real.
- The 2FA second box. Nobody has 2FA enrolled.
- Connecting from claude.ai itself.
- Use in the iPhone app and in voice mode.

The first real test is Devon doing "Add it" above.

## Later

- A branded sign-in / consent page instead of the browser box. It would go on
  `app.dcsolarkc.com/connect` (a small route in `app/`) or behind the Supabase
  custom-domain add-on. Supabase's own OAuth 2.1 server (beta) could then replace the
  hand-rolled one. It also needs a consent page at Site URL + path.
