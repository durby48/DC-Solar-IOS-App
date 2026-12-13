# The Boardroom

Devon's in-app AI board (2026-12-13). It replaced Jarvis in the menus. Six AI agents brief him by voice every weekday at **6:45 AM Central**, for about 15 minutes. Their reports show on screen while they talk. The board keeps a memory that grows from what he says back.

**The agents only report.** Nothing is sent, paid or changed unless Devon taps a button. The only thing the app writes on his behalf is a memory or a task, and only after he confirms it.

Open it from Home (the admin row), from Systems Management → Boardroom, at `/boardroom` on app.dcsolarkc.com, or with `dcsolarkc://boardroom` on the phone. Expo Router routes the app scheme by path, so the deep link needs no extra code. It is for owners and operators only (`useAdminOnlyScreen` + RLS).

## How it works

```
 ~5:45 AM weekdays                          6:45 AM
 ┌──────────────────────────┐              ┌──────────────────────────────────────┐
 │ Scheduled Claude session │  MCP tools   │ DC Solar app — /boardroom            │
 │ ("homework")             │ ───────────► │ reads board_briefings, speaks them,  │
 │ get_board_context        │              │ shows cards; Devon replies by voice: │
 │ quality_check, billing…  │              │  • memory  → board_memory            │
 │ post_board_briefing ×6   │              │  • task    → tasks                   │
 └──────────────────────────┘              │  • question→ assistant fn (Claude)   │
                                           └──────────────────────────────────────┘
```

1. **Homework (about 5:45 AM, weekdays).** A scheduled Claude session uses the DC Solar connector (`supabase/functions/mcp`, see `docs/CLAUDE_CONNECTOR.md`). It reads the board's memory and the last meeting's replies, gathers the numbers, and writes one briefing per agent with `post_board_briefing`. It is not built yet; set it up with the instructions below.
2. **Meeting (6:45 AM).** Devon opens the Boardroom and taps **Start meeting**. Each agent with a briefing says its name, then its script, one sentence at a time, in its own built-in voice: iPhone voices in the app, the browser's `speechSynthesis` voices on the PC. Its cards show on screen; tapping one opens that job, customer, lead or app screen. The controls are Pause / Resume (it resumes at the current sentence), Skip, Next and Stop. Tapping a seat jumps to that agent.
3. **Replies.** After an agent speaks, or any time he holds the mic, Devon talks or types. The iPhone uses on-device speech recognition. Chrome, Edge and Safari on the PC use the browser's recognizer; Firefox can only type. He then chooses one of:
   - **Save as memory**, for just this agent or the whole board, as a preference, an instruction or something to watch. It goes to `board_memory` and every later homework run reads it.
   - **Make a task**, which goes to `tasks` through `lib/tasks.ts`.
   - **Ask a follow-up**, which goes to the `assistant` edge function `{ action: 'board' }`. That call uses the Claude API with the agent's latest briefing and the board's memory as context and **read-only** tools. The answer is spoken back in the agent's voice. The function enforces the monthly cap.

   Every reply is logged in `board_meeting_log`, so the next homework run knows what he said.
4. **The floating mic ("Tell the board").** It sits on every screen for admins. Hold it and talk, then a sheet asks whether to save the words as a board memory (whole board or one agent) or make them a task. A tap opens the Boardroom.
5. **No briefing today.** The screen says the homework runs at 5:45 AM on weekdays and shows the latest earlier briefings, which can still be played.

Voices: a seat's `voice_name` wins if the device has a voice by that name. Otherwise the seats are dealt different English voices in seat order, and each seat's pitch (0.9–1.1) tells them apart where a device has few voices. The speaking speed is the seat's rate × the Jarvis speed setting. Nothing speaks during a phone call, and a call pauses the meeting.

## Tables (migration `supabase/migrations/2026-12-13_boardroom.sql`)

| Table | What | Who writes |
|---|---|---|
| `board_agents` | The six seats: `key`, `display_name`, `role`, `brief`, `sort_order`, `color` (an accent token: rose, amber, teal, indigo, violet, lime), `voice_rate`, `voice_pitch`, `voice_name`, `enabled`. | Seeded. Admins may edit them. |
| `board_briefings` | One per (agent, `meeting_date`): `headline`, `spoken_script`, `cards` jsonb, `source`. | MCP `post_board_briefing` (service role) |
| `board_memory` | `agent_key` (a seat or `board`), `body`, `kind` (preference / instruction / watch), `source` (meeting / manual / claude), `active`, `created_by`. A trigger rejects unknown agent keys. | App, MCP `save_board_memory` |
| `board_meeting_log` | `meeting_date`, `agent_key`, `reply_transcript`, `outcome` (memory / task / question), `memory_id`, `task_title`, `question`, `answer`. | App (memory/task), `assistant` fn (question) |
| `board_settings` | `monthly_question_cap_usd` (default **$25**). | App (Boardroom settings) |
| `assistant_usage` | One row per Anthropic call: `mode` (boardroom / chat), `model`, `input_tokens`, `output_tokens`, `cost_usd` (estimated). | `assistant` fn only (service role) |

RLS: every table is `is_company_admin(company)` (owner / operator / elevated developer). `assistant_usage` is read-only to them, and anon has no grants.

Card shape (`cards[]`):

```json
{ "title": "Cromwell — invoice 61 days old", "value": "$9,100", "detail": "Last reminder Nov 30.",
  "severity": "urgent", "link": { "kind": "job", "id": "<job uuid>" } }
```

`severity` is one of `info | good | warn | urgent`. `link.kind` is `job` (uuid, or DC-26xxx, which the tool resolves to the id), `customer` (uuid), `lead` (uuid), or `route` with `route: "/financials"`.

## MCP tools (in `supabase/functions/mcp/index.ts`)

| Tool | Kind | Use |
|---|---|---|
| `get_board_context` | read | Date (Central), weekday, `is_meeting_day`, agents and their briefs, active memory grouped by agent (`board` = all), previous meeting's replies + headlines, briefings already posted today, the card format. |
| `post_board_briefing` | write | Replaces one agent's briefing for a date (upsert on company+agent+date). Validates the agent key, up to 12 cards, links. |
| `save_board_memory` | write | Adds a memory (`source: claude`); skips exact duplicates. |
| `list_board_memory` | read | Memories, for one agent or all. |
| `quality_check` | read | Active and recently Complete jobs (default 60 days) missing photos (`job_photos`), hours (`employee_hours` + `time_entries`), a contract (`job_documents.doc_type='contract'` or a `finance_entries` contract), before/after photos (captions first, else upload date vs. first/last `job_schedule_dates` day, which is approximate); receipts with no job. |
| `billing_check` | read | Work done but no invoice, invoices still `draft`, open balances by age of the newest invoice (0–30 / 31–60 / 61–90 / 90+), Complete jobs with nothing paid. Uses the app ledger. |

The existing tools still apply: `search_crm`, `get_customer`, `get_job`, `list_schedule`, `list_open_invoices`, `financial_snapshot`, `list_recent_messages`, `add_note`, `create_task`. Every call is audited in `mcp_audit`.

## Instructions for the scheduled homework session

Paste this as the scheduled task's prompt. Run it weekdays at about **5:45 AM America/Chicago** with the DC Solar connector on.

> You are preparing the DC Solar Boardroom for Devon's 6:45 AM meeting. Use only the DC Solar connector. You only report: never send, change or pay anything, and never use `add_note` or `create_task`.
>
> 1. Call `get_board_context`. If `is_meeting_day` is false, stop. **Read `memory` first and follow it**: `board` items apply to every agent, and an agent's own items apply to that agent. Read `previous_meeting.devon_replies` and follow up on anything he asked for.
> 2. Gather the data, then for each agent call `post_board_briefing` once with:
>    - `headline`: one line, under 120 characters, with the most important thing first.
>    - `spoken_script`: **150–300 words**, written to be spoken. Use plain sentences with no lists, markdown, URLs or emoji. Say numbers naturally ("about nine thousand dollars", "three jobs"). Open with the single most important point, end with one clear recommendation or question for Devon, and do not repeat the agent's name (the app says it).
>    - `cards`: 2–8 cards, one per item worth tapping, each with `title`, `value`, a one-sentence `detail`, a `severity`, and a `link` to the job, customer, lead or app route.
>    If an agent has nothing new, still post a short briefing that says so.
> 3. Agents:
>    - **marketing** (Marketing): new leads since the last meeting and their sources (`search_crm` / `list_schedule` for appointments; the lead `source` field), website and Google Business Profile views, impressions and ad spend **if a source is available to you**; otherwise say plainly which numbers are not connected yet. Give one concrete local idea (KC metro, storm or hail season, re-roof partners, reviews).
>    - **cfo** (Fractional CFO): `billing_check` + `list_open_invoices` + `financial_snapshot` (this month and year to date). Cover overdue invoices by age (oldest and largest first), draft invoices still to send, work done but not invoiced, Complete jobs with nothing paid, the cash or bank balance, and anything unusual. Link cards to jobs.
>    - **quality** (Quality Control): `quality_check`. Cover the jobs missing photos, hours, a contract or before/after photos, worst first; receipts with no job; and who should fix each one if `get_job` shows the crew.
>    - **growth** (Growth): `list_schedule` for yesterday (what happened that still needs logging: notes, hours, photos, stage moves), and for today and tomorrow (prep: crews, materials, appointments). Recommend one or two growth moves for the week (follow-ups on warm leads, referral partners, reviews to ask for). Remember his standing commitments if memory lists them.
>    - **invoices** (Invoices & Reviews): from `billing_check`, take the jobs that are finished and invoiced but unpaid, or ready to invoice. For each (at most 5), put a **draft** invoice email with a Google review request in the card `detail`, or summarise it there and say the full draft is ready to copy. Say clearly that Devon must approve every send, and that the app sends nothing. Mention that Stripe pay links exist for card payers, but most customers pay by ACH.
>    - **portfolio** (Portfolio): Complete jobs from the last 60 days (`quality_check` lists them; `get_job` for detail). Score each one 1–10 for website marketability: photo count and quality hints, before/after, system size (`module_count`), roof or story interest, location in the KC metro, and customer permission if noted. List the best 1–3 with their score and reasons, and **ask** whether to add them to the dcsolarkc.com portfolio. Do not add anything yourself.
> 4. Finish by calling `get_board_context` again and checking that `already_posted` has every enabled agent.

## Setup (in order; nothing below has been done yet)

1. **Apply the migration.** Use the Management API `database/query` with `supabase/migrations/2026-12-13_boardroom.sql` (from Devon's PC: `scripts\db\query.ps1 -TokenFile … -File …`). Then **prove RLS by impersonation**, using the probe at the bottom of the migration. An owner should see 6 agents. A crew login should see 0, read no usage, and be refused a memory insert.
2. **Deploy `mcp`** (with `qbo-books/index.ts`, `verify_jwt: false`) as described in `docs/CLAUDE_CONNECTOR.md` → Deploy. Then run the smoke test: a `POST` with no token returns 401.
3. **Deploy `assistant`** (with `qbo-books/index.ts`, `verify_jwt` **on**). `POST …/functions/deploy?slug=assistant`, metadata `{"entrypoint_path":"assistant/index.ts","name":"assistant","verify_jwt":true}`.
4. **Set `ANTHROPIC_API_KEY`**, an API key from platform.claude.com (Settings → API keys), as an edge-function secret. Optional settings: `ANTHROPIC_MODEL` (default `claude-sonnet-5-5`) and `ANTHROPIC_EFFORT` (default `low`). Until the key is set, follow-up questions answer "Live questions are not switched on yet" and are still logged. Set a spend limit in the Anthropic console too, as a second guard on top of the app's $25/month cap.
5. **Ship the app.** Run `npx tsc --noEmit` and `npx expo export --platform web`, then `git push` (web) and `eas update --channel production` (phones, runtime 7; no native change). The iPhone voices and recognition use expo-speech and expo-speech-recognition, which have been in the binary since build 43.
6. **Create the scheduled homework session.** It runs weekdays at about 5:45 AM Central with the DC Solar connector, and its prompt is the instructions above.

## Cost and cap

Follow-up questions use the Claude API, billed per token. `assistant_usage` records an estimate per call. The price table is in `supabase/functions/assistant/index.ts`, and an unknown model is priced at Opus rates so the estimate errs high. Once this month's estimated spend (Chicago calendar month) reaches `board_settings.monthly_question_cap_usd`, both the board and the legacy chat mode refuse and say so out loud. Change the cap in the Boardroom → settings (sliders icon). The homework itself runs in a Claude session, not through this API key.

## Files

- `app/src/app/boardroom.tsx`: the screen (meeting player, reply panel, settings).
- `app/src/components/board/*`: seats and cards, the memory sheet, and the "Tell the board" sheet.
- `app/src/lib/board.ts` (data) and `app/src/lib/boardVoice.ts` (voices).
- `app/src/lib/speech.ts`: the web side, now with Web Speech recognition. `speech.native.ts` gained a `pitch` option.
- `app/src/components/assistant/AssistantMic.tsx`: the floating mic, now "Tell the board".
- `app/src/lib/hub.ts`: the Boardroom entry, which replaces Jarvis. `/assistant` is still routable.
- `supabase/functions/mcp/index.ts` and `supabase/functions/assistant/index.ts`.
