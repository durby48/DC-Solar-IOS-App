# Boardroom voice agents (ElevenLabs)

Devon talks to the Boardroom by voice through ElevenLabs Conversational AI (2026-12-15).
The six seats are the **same agents** as `board_agents` / `/boardroom` in the app: same keys,
names and briefs, and they read and write the same `board_memory` and `board_briefings`
through the DC Solar connector. A seventh agent, **Chief of Staff**, is the front door and
hands Devon to a seat.

| Agent (ElevenLabs workspace of devonsd311@gmail.com) | Board key | Voice | agent_id |
|---|---|---|---|
| DC Solar - Chief of Staff | `board` | Eric | `agent_1701m9vqsfw6fxx8pw5fy2b8n8r2` |
| DC Solar Boardroom - Marketing | `marketing` | Jessica | `agent_4901m9vqren2errtefgyec02m1ys` |
| DC Solar Boardroom - Fractional CFO | `cfo` | Roger | `agent_1501m9vqqaa3eg1szr9k79c86raz` |
| DC Solar Boardroom - Quality Control | `quality` | Chris | `agent_2701m9vqrh1seed9mtp91df9s3v2` |
| DC Solar Boardroom - Growth | `growth` | Will | `agent_0001m9vqrkcsfm0vsqjb818ynza5` |
| DC Solar Boardroom - Invoices & Reviews | `invoices` | River | `agent_7501m9vqrn4qenmtbp0v3d8ypk7h` |
| DC Solar Boardroom - Portfolio | `portfolio` | Matilda | `agent_6901m9vqsdr3fq6sj5z9dv1a3rk0` |

LLM: `claude-sonnet-5-5` (reasoning low), timezone America/Chicago. Billed by ElevenLabs
(LLM cost is passed through on the ElevenLabs plan), not the app's `ANTHROPIC_API_KEY`.

## How they reach the data

ElevenLabs MCP servers are not on the Starter plan, and the connector's OAuth only accepts
Claude callbacks, so the agents use **webhook tools** against a small REST door on the same
`mcp` function:

```
POST https://kjamxfezsathrsbztiln.supabase.co/functions/v1/mcp/voice/tools/<tool>
Authorization: Bearer dcsv_…      body: the tool's arguments as JSON   (GET for no-arg tools)
→ { ok: true, data } | { ok: false, error }
```

- The key is a static random `dcsv_…` token. Only its SHA-256 lives in the function secrets
  `MCP_VOICE_KEY_SHA256`, with `MCP_VOICE_KEY_EMAIL` (the owner account it acts as; the
  role is re-checked on every call). Unset either secret = voice access off.
- The key itself is in the vault (`80 Secrets/dcsolar-mcp-voice-key.txt`) and in the
  ElevenLabs workspace secret `dcsolar_mcp_voice_key` (value `Bearer dcsv_…`). Never in git.
- Voice callers get every tool except `post_board_briefing` (briefings are homework-only).
  The voice key is also accepted on the MCP endpoint itself, with the same rule.
- Audit: `mcp_audit.email` shows `<email> (voice)` and `grant_id` is null.
- 14 webhook tools, one per connector tool, are shared by all seven agents.

Rotate: make a new `dcsv_` + 64 hex key, update the ElevenLabs secret, the vault file and
`MCP_VOICE_KEY_SHA256`.

## Deploy

Same as `docs/CLAUDE_CONNECTOR.md` → Deploy (`verify_jwt: false`, include `qbo-books/index.ts`),
plus the two secrets (`POST /v1/projects/kjamxfezsathrsbztiln/secrets`). Smoke test:
`GET …/mcp/voice/tools/billing_check` with no key → 401, with the key → 200 `ok: true`.

## Live talk in the Boardroom (2026-12-15)

Devon talks with any seat, in its ElevenLabs voice, from /boardroom ("Talk live" on a seat,
phone icon in the header = Chief of Staff).

- `supabase/functions/voice-token` (verify_jwt **on**, owner / operator / developer only)
  maps a seat key (`chief`, `marketing`, `cfo`, `quality`, `growth`, `invoices`, `portfolio`)
  to its agent id and returns a short-lived WebRTC conversation token from
  `GET https://api.elevenlabs.io/v1/convai/conversation/token?agent_id=…`.
  Secret `ELEVENLABS_API_KEY` (vault `80 Secrets/elevenlabs-api-key.txt`). Optional
  `ELEVENLABS_AGENTS` JSON overrides the seat → agent map.
- Web (app.dcsolarkc.com): `components/board/LiveTalk.tsx` runs the session in the page with
  `@elevenlabs/client` (`components/board/LiveCallView.tsx`).
- Phone: `LiveTalk.native.tsx` opens `https://app.dcsolarkc.com/voice-call#t=…&n=…&embed=1`
  in a `react-native-webview` (mic granted to the page, inline playback). The page posts
  `{type:'ended'}` back to close the sheet. The native app never bundles `@elevenlabs/client`
  (`LiveCallView.native.tsx` is a stub), so Twilio keeps the only native WebRTC stack.
  Refused while a Twilio call is live. Needs a build with react-native-webview (runtime 8);
  older builds show "update from TestFlight".
- Once live talk is deployed, turn **ElevenLabs auth on** for all seven agents
  (`platform_settings.auth.enable_auth = true`) so a bare agent id can no longer start a call.
  The ElevenLabs "talk to agent" test links stop working after that, by design.

Deploy `voice-token` (multipart; on Windows PowerShell 5.1 put the metadata JSON in a file and
pass `-F "metadata=<file;type=application/json"`, because inline JSON loses its quotes):

```
POST https://api.supabase.com/v1/projects/kjamxfezsathrsbztiln/functions/deploy?slug=voice-token
  metadata: {"entrypoint_path":"voice-token/index.ts","name":"voice-token","verify_jwt":true}
  file: voice-token/index.ts
```

Smoke test: `POST …/functions/v1/voice-token` with no auth → 401.

**Status (2026-12-15):** secret set, `voice-token` v1 ACTIVE, web /voice-call live, iOS build 45
(runtime 8) sent to TestFlight. ElevenLabs agent auth is **not yet on** (needs Devon's yes).
