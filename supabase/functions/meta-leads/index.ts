/**
 * meta-leads: Facebook / Instagram lead forms → CRM leads.
 *
 * Meta calls this when someone submits an instant form on the DC Solar Page.
 * The call carries only an id, so this reads the lead from the Graph API and
 * hands it to public.intake_lead, the same function the website form uses.
 * The follow-up task and the admins' push come from the existing triggers.
 *
 *   GET                          Meta's address check (META_VERIFY_TOKEN)
 *   POST, X-Hub-Signature-256    a lead notification (META_APP_SECRET)
 *   POST, x-meta-leads-secret    catch-up, ?days=1..90 (META_LEADS_SYNC_SECRET)
 *
 * SMS consent is never inferred: a phone number on a form is not an opt-in.
 *
 * Deploy with verify_jwt OFF; it checks its own secrets. Send lib.ts too.
 * Setup: docs/META_LEADS_SETUP.md.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { type Config, handle } from './lib.ts';

const env = (k: string) => (Deno.env.get(k) ?? '').trim();
const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

Deno.serve((req) => {
  const cfg: Config = {
    pageId: env('META_PAGE_ID'),
    pageToken: env('META_PAGE_TOKEN'),
    appSecret: env('META_APP_SECRET'),
    verifyToken: env('META_VERIFY_TOKEN'),
    syncSecret: env('META_LEADS_SYNC_SECRET'),
  };
  return handle(req, cfg, {
    fetch: (url, init) => fetch(url, init),
    now: () => new Date(),
    intake: async (args) => {
      const { data, error } = await db.rpc('intake_lead', args);
      if (error) throw new Error(`intake_lead ${error.code}`);
      return data[0];
    },
  });
});
