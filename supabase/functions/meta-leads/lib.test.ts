// deno test --no-lock --allow-read --allow-env --allow-net --allow-sys supabase/functions/meta-leads/
// Runs the real intake_lead SQL from the migration in an in-memory Postgres.
import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { PGlite } from 'npm:@electric-sql/pglite@0.3';
import { type Config, type Deps, handle, type IntakeArgs } from './lib.ts';

const cfg: Config = { pageId: '178419422029721', pageToken: 'tok', appSecret: 'app', verifyToken: 'verify', syncSecret: 'sync' };
const ID = '12345678901234567';
const LEAD = {
  id: ID, created_time: '2026-12-16T18:00:00+0000', campaign_name: 'Phase 2',
  field_data: [
    { name: 'full_name', values: ['Test Person'] }, { name: 'phone_number', values: ['+18165550199'] },
    { name: 'email', values: ['Test@Example.com'] }, { name: 'city', values: ['Olathe'] },
    { name: 'is_your_roof_being_replaced?', values: ['Yes'] },
  ],
};

async function database() {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated;
    create table leads (id uuid primary key default gen_random_uuid(), company text, created_at timestamptz, name text, phone text,
      email text, address text, source text, notes text, status text, created_by text,
      phone_e164 text generated always as (case when length(regexp_replace(phone,'[^0-9]','','g'))=11 then '+'||regexp_replace(phone,'[^0-9]','','g') end) stored);
    create table customers (id uuid, company text, name text, phone_e164 text, email text, archived_at timestamptz, created_at timestamptz);
    create table quote_requests (id uuid, name text);`);
  await pg.exec(await Deno.readTextFile(new URL('../../migrations/2026-09-07_lead_intake.sql', import.meta.url)));
  return pg;
}

function deps(pg: PGlite, graph: (url: URL) => Response): Deps {
  return {
    now: () => new Date('2026-12-16T20:00:00Z'),
    fetch: (u) => Promise.resolve(graph(new URL(u))),
    intake: async (a: IntakeArgs) => {
      const keys = Object.keys(a) as (keyof IntakeArgs)[];
      const r = await pg.query<{ outcome: string }>(
        `select * from intake_lead(p_service => null, ${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`, keys.map((k) => a[k]));
      return r.rows[0];
    },
  };
}

async function signed(body: string, secret = 'app') {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  return new Request('https://x/meta-leads', { method: 'POST', body, headers: { 'x-hub-signature-256': 'sha256=' + [...sig].map((b) => b.toString(16).padStart(2, '0')).join('') } });
}
// Bare numeric ids, exactly as Meta documents them.
const event = (page = cfg.pageId) => `{"object":"page","entry":[{"id":${page},"changes":[{"field":"leadgen","value":{"leadgen_id":${ID},"page_id":${page}}}]}]}`;

Deno.test('a form lead becomes one CRM lead, retries do not duplicate it', async () => {
  const pg = await database();
  const d = deps(pg, (u) => { assertStringIncludes(u.pathname, ID); return Response.json(LEAD); });
  assertEquals((await handle(await signed(event()), cfg, d)).status, 200);
  assertEquals((await handle(await signed(event()), cfg, d)).status, 200);
  const { rows } = await pg.query<Record<string, string>>('select * from leads');
  assertEquals(rows.length, 1);
  assertEquals([rows[0].name, rows[0].email, rows[0].phone_e164, rows[0].source, rows[0].status, rows[0].address, rows[0].sms_opt_in_at],
    ['Test Person', 'test@example.com', '+18165550199', 'Facebook', 'new', 'Olathe', null]);
  assertStringIncludes(rows[0].notes, 'is your roof being replaced?: Yes');
  assertStringIncludes(rows[0].notes, 'Campaign: Phase 2');
  await pg.close();
});

Deno.test('forged, wrong-page and failed calls create nothing', async () => {
  const pg = await database();
  const d = deps(pg, () => Response.json({ error: { message: 'down' } }, { status: 500 }));
  assertEquals((await handle(await signed(event(), 'wrong'), cfg, d)).status, 401);
  assertEquals((await (await handle(await signed(event('999')), cfg, d)).json()).received, 0);
  assertEquals((await handle(await signed(event()), cfg, d)).status, 500); // so Meta retries
  assertEquals((await pg.query('select 1 from leads')).rows.length, 0);
  await pg.close();
});

Deno.test('address check and missing setup', async () => {
  const d = {} as Deps;
  const get = (t: string) => handle(new Request(`https://x/?hub.mode=subscribe&hub.verify_token=${t}&hub.challenge=42`), cfg, d);
  assertEquals(await (await get('verify')).text(), '42');
  assertEquals((await get('nope')).status, 403);
  assertEquals((await handle(new Request('https://x/'), { ...cfg, pageToken: '' }, d)).status, 503);
});

Deno.test('catch-up reads every page of leads, without campaign access', async () => {
  const pg = await database();
  const d = deps(pg, (u) => {
    if (u.pathname.endsWith('/leadgen_forms')) return Response.json({ data: [{ id: '7' }] });
    if (u.searchParams.get('fields')!.includes('campaign_name')) return Response.json({ error: { message: 'no access' } }, { status: 403 });
    return u.searchParams.get('after')
      ? Response.json({ data: [{ ...LEAD, id: '2' }] })
      : Response.json({ data: [{ ...LEAD, id: '1' }], paging: { next: 'x', cursors: { after: 'c' } } });
  });
  const call = (s: string) => handle(new Request('https://x/?days=30', { method: 'POST', headers: { 'x-meta-leads-secret': s } }), cfg, d);
  assertEquals((await call('wrong')).status, 401);
  assertEquals(await (await call('sync')).json(), { ok: true, forms: 1, created: 2, duplicate: 0, failed: 0 });
  assertEquals((await (await call('sync')).json()).duplicate, 2);
  await pg.close();
});

const WHO = 'which_best_describes_you?', PANELS = 'do_you_have_solar_panels_on_your_home_now?', ADD = 'are_you_looking_to_add_solar?';
const PATHS: [string, string | null, Record<string, string>][] = [
  ['Facebook · Contractors', 'Contractors', { [WHO]: 'Roofer or contractor', 'what_is_your_company_name?': 'Test Roofing' }],
  ['Facebook · Detach & Reset', 'Detach & reset', { [WHO]: 'Homeowner', 'how_many_solar_panels_do_you_have?': 'not sure', [PANELS]: 'Yes' }],
  ['Facebook · New Install', 'New install', { [WHO]: 'homeowner', [PANELS]: 'no', [ADD]: 'yes,_in_the_next_6_months' }],
  ['Facebook · Non-Solar', 'Non-solar', { 'Which best describes you?': 'Homeowner', 'Do you have solar panels on your home now?': 'No', 'Are you looking to add solar?': 'Just looking' }],
  ['Facebook', null, { [WHO]: 'Renter' }],
  ['Facebook', null, { [WHO]: 'Homeowner', [PANELS]: 'No' }],
];
for (const [source, list, answers] of PATHS) {
  Deno.test(`list tag: ${JSON.stringify(Object.values(answers))} -> ${source}`, async () => {
    const pg = await database();
    const field_data = [...LEAD.field_data.slice(0, 3), ...Object.entries(answers).map(([name, v]) => ({ name, values: [v] }))];
    const d = deps(pg, () => Response.json({ ...LEAD, field_data }));
    assertEquals((await handle(await signed(event()), cfg, d)).status, 200);
    const { rows } = await pg.query<Record<string, string>>('select source, notes from leads');
    assertEquals(rows.map((r) => r.source), [source]);
    assertEquals(/List: (.*)/.exec(rows[0].notes)?.[1] ?? null, list);
    await pg.close();
  });
}
