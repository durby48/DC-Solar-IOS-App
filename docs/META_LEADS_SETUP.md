# Facebook lead forms → CRM

Status (2026-12-16): **live.** The Meta app is published and Facebook delivers leads to the CRM in about 5 seconds. All four lists were tested with test leads sent by Facebook.

Flow: instant form → Meta webhook → `meta-leads` edge function → `intake_lead` → `leads` (source **Facebook**) → existing follow-up task + admin push.

| | |
|---|---|
| Page | DC Solar KC, `178419422029721` |
| Ad account | `1808447266938639` |
| Callback URL | `https://kjamxfezsathrsbztiln.supabase.co/functions/v1/meta-leads` |

## 1. In Meta (a DC Solar KC business admin)
1. developers.facebook.com → create a Business app owned by the **DC Solar KC** business.
2. Create a system user token (Business settings → System users) with the app, the Page and the ad account assigned, and these permissions: `leads_retrieval`, `pages_manage_metadata`, `pages_show_list`, `pages_read_engagement`, `ads_management`, `pages_manage_ads`. Use it to get the **Page** token (`GET /178419422029721?fields=access_token`).
3. If Leads Access Manager has been customised, give that system user and the app access to leads.
4. The app must be **published** (it needs a privacy policy URL). While it was unpublished, Facebook created test leads but never delivered them. No App Review was asked for.

## 2. In Supabase (needs the owner's yes)
1. Secrets: `META_PAGE_ID`, `META_PAGE_TOKEN`, `META_APP_SECRET`, plus two long random values, `META_VERIFY_TOKEN` and `META_LEADS_SYNC_SECRET`. Keep them in `80 Secrets`, never here.
   `META_PAGE_ID` / `META_PAGE_TOKEN` are also read by `marketing-sync`; use one token with both sets of permissions.
2. Deploy `meta-leads/index.ts` **and** `meta-leads/lib.ts` with `verify_jwt: false`.

## 3. Connect
1. App → Webhooks → **Page** → callback URL above + `META_VERIFY_TOKEN` → subscribe to `leadgen`.
2. Install the app on the Page: `POST /178419422029721/subscribed_apps?subscribed_fields=leadgen` with the Page token.

## 4. Prove it
1. Send one lead from https://developers.facebook.com/tools/lead-ads-testing. Warn the owner first: it pushes the admins' phones.
2. CRM → Leads should show it with source Facebook. Delete it afterwards.

## Catch-up
`POST <callback URL>?days=30` with header `x-meta-leads-secret`. Safe to repeat. Use it for leads submitted before the connection. It is not scheduled.

## List tags
Each lead's source becomes `Facebook · <list>`, so the CRM's Source filter sorts them. The notes also start with `List: …`.

| Form answers | Source in the CRM |
|---|---|
| Roofer or contractor | Facebook · Contractors |
| Homeowner, has panels | Facebook · Detach & Reset |
| Homeowner, no panels, "Yes, in the next 6 months" | Facebook · New Install |
| Homeowner, no panels, "Just looking" | Facebook · Non-Solar |
| Anything unclear, or a form without these questions | Facebook (no list, never guessed) |

The match depends on the wording of form questions 1 to 3: "Which **best describes you**?", "Do you **have solar panels on your home** now?", "Are you **looking to add solar**?". If the published form rewords them, update `leadList` in `lib.ts`. In step 4, send one test lead per list. Through the API (`POST /<form id>/test_leads`), `field_data` must answer **every** question on the form or Meta refuses it, and only one test lead can exist per form at a time.

## Rules
- Texting consent is never set from a Facebook lead. Form answers go into the lead's notes.
- A lead Meta could not deliver is retried by Meta for up to 36 hours.
