/**
 * voice-token — lets the Boardroom talk LIVE with the ElevenLabs agents
 * (2026-12-15, docs/VOICE_AGENTS.md).
 *
 * The app asks for one seat ("cfo", "chief", ...) and gets back a short-lived
 * ElevenLabs conversation token for that seat's agent. The phone and the web
 * page then open a WebRTC voice session straight to ElevenLabs with it; the
 * agent (Claude as its LLM) reads and writes the same board_memory and CRM
 * through the DC Solar connector's voice door, so it is the SAME agent as the
 * seat in /boardroom.
 *
 * The ElevenLabs API key never leaves the server. The agents have
 * ElevenLabs auth switched on, so a bare agent id is not enough to start a
 * call: this token is the only way in.
 *
 *   POST { agent: 'cfo' }  → { ok: true, token, agentId, agent }
 *   POST { action: 'status' } → { ok: true, configured, agents: [...] }
 *
 * verify_jwt ON; owner / operator (or a developer) only.
 * Secret: ELEVENLABS_API_KEY. Optional ELEVENLABS_AGENTS = JSON {key: agent_id}
 * to repoint seats without a redeploy.
 */

import { createClient } from 'jsr:@supabase/supabase-js@2';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

/** Board seat key → ElevenLabs agent id (created 2026-12-15, docs/VOICE_AGENTS.md). */
const DEFAULT_AGENTS: Record<string, string> = {
  chief: 'agent_1701m9vqsfw6fxx8pw5fy2b8n8r2',
  marketing: 'agent_4901m9vqren2errtefgyec02m1ys',
  cfo: 'agent_1501m9vqqaa3eg1szr9k79c86raz',
  quality: 'agent_2701m9vqrh1seed9mtp91df9s3v2',
  growth: 'agent_0001m9vqrkcsfm0vsqjb818ynza5',
  invoices: 'agent_7501m9vqrn4qenmtbp0v3d8ypk7h',
  portfolio: 'agent_6901m9vqsdr3fq6sj5z9dv1a3rk0',
};

function agentMap(): Record<string, string> {
  const raw = Deno.env.get('ELEVENLABS_AGENTS');
  if (!raw) return DEFAULT_AGENTS;
  try {
    return { ...DEFAULT_AGENTS, ...(JSON.parse(raw) as Record<string, string>) };
  } catch {
    return DEFAULT_AGENTS;
  }
}

function json(payload: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...CORS_HEADERS } });
}
const fail = (status: number, code: string, error: string) => json({ ok: false, code, error }, status);

if (import.meta.main) Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return fail(405, 'method_not_allowed', 'POST only');
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceKey) return fail(500, 'not_configured', 'Server is missing its Supabase settings.');
  const admin = createClient(supabaseUrl, serviceKey);

  try {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: userData } = await admin.auth.getUser(jwt);
    const email = userData?.user?.email?.toLowerCase();
    if (!email) return fail(401, 'unauthorized', 'Not signed in.');
    const { data: employee } = await admin.from('employees').select('is_developer, role').eq('email', email).maybeSingle();
    const emp = employee as { is_developer?: boolean; role?: string } | null;
    const role = emp?.is_developer ? 'owner' : emp?.role;
    if (role !== 'owner' && role !== 'operator') return fail(403, 'forbidden', 'The Boardroom is for administrators.');

    const body = (await req.json().catch(() => ({}))) as { action?: string; agent?: string };
    const key = Deno.env.get('ELEVENLABS_API_KEY')?.trim();
    const agents = agentMap();

    if (body.action === 'status') return json({ ok: true, configured: Boolean(key), agents: Object.keys(agents) });

    const seat = String(body.agent ?? '').toLowerCase();
    const agentId = agents[seat];
    if (!agentId) return fail(404, 'unknown_agent', `No voice agent for "${seat}".`);
    if (!key) return fail(503, 'not_configured', 'Live voice is not switched on yet (ELEVENLABS_API_KEY is missing).');

    const res = await fetch(`https://api.elevenlabs.io/v1/convai/conversation/token?agent_id=${encodeURIComponent(agentId)}`, {
      headers: { 'xi-api-key': key },
    });
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 300);
      console.error('elevenlabs token failed', res.status, detail);
      const quota = res.status === 401 && /quota|credit/i.test(detail);
      return fail(502, quota ? 'quota' : 'upstream', quota ? 'ElevenLabs is out of credits this month.' : `ElevenLabs refused the call (${res.status}).`);
    }
    const { token } = (await res.json()) as { token?: string };
    if (!token) return fail(502, 'upstream', 'ElevenLabs sent no token.');
    return json({ ok: true, token, agentId, agent: seat });
  } catch (e) {
    console.error('voice-token', e);
    return fail(500, 'error', 'Could not start the call.');
  }
});
