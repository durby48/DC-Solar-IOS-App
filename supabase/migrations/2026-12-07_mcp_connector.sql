-- DC Solar connector for Claude (remote MCP server, edge function `mcp`).
--
-- The function is its own OAuth 2.1 authorization server (authorization code
-- + PKCE S256, dynamic client registration, rotating refresh tokens). These
-- tables hold its state. Codes and tokens are stored ONLY as SHA-256 hashes.
--
-- Security: RLS on with ZERO policies and every privilege revoked from anon
-- and authenticated, so no client key can read or write any of it — only the
-- service role inside the function. See docs/CLAUDE_CONNECTOR.md.
begin;

-- Clients registered by Claude through RFC 7591 dynamic client registration.
create table if not exists public.mcp_oauth_clients (
  client_id     text primary key,
  client_name   text,
  redirect_uris text[] not null,
  created_at    timestamptz not null default now(),
  created_ip    text,
  last_used_at  timestamptz
);

-- One row per /authorize visit. After a successful sign-in it carries the
-- one-time authorization code (hashed) until the token exchange uses it.
create table if not exists public.mcp_oauth_requests (
  id              text primary key,
  client_id       text not null references public.mcp_oauth_clients(client_id) on delete cascade,
  redirect_uri    text not null,
  state           text,
  code_challenge  text not null,
  scope           text,
  resource        text,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null,
  -- set when the password step passes but an authenticator code is still due
  mfa_user_id     uuid,
  mfa_factor_id   uuid,
  mfa_access_token text,
  -- set when sign-in completes
  user_id         uuid,
  email           text,
  code_hash       text unique,
  code_expires_at timestamptz,
  code_used_at    timestamptz,
  denied_reason   text
);

-- A grant = one connection (one Claude account linked to one DC Solar login).
-- Revoking it kills every token issued under it.
create table if not exists public.mcp_oauth_grants (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null,
  email          text not null,
  client_id      text not null,
  scope          text,
  resource       text,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null,
  last_used_at   timestamptz,
  revoked_at     timestamptz,
  revoked_reason text
);

create table if not exists public.mcp_oauth_tokens (
  token_hash  text primary key,
  grant_id    uuid not null references public.mcp_oauth_grants(id) on delete cascade,
  kind        text not null check (kind in ('access', 'refresh')),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz            -- refresh tokens: set when rotated
);
create index if not exists mcp_oauth_tokens_grant_idx on public.mcp_oauth_tokens (grant_id);

-- Sign-in attempts on the connector's login step (lockout after repeated failures).
create table if not exists public.mcp_login_attempts (
  id     bigserial primary key,
  at     timestamptz not null default now(),
  email  text,
  ip     text,
  ok     boolean not null,
  reason text
);
create index if not exists mcp_login_attempts_email_idx on public.mcp_login_attempts (email, at desc);
create index if not exists mcp_login_attempts_ip_idx on public.mcp_login_attempts (ip, at desc);

-- Every tool call Claude makes, who made it and whether it worked.
create table if not exists public.mcp_audit (
  id       bigserial primary key,
  at       timestamptz not null default now(),
  grant_id uuid,
  email    text,
  tool     text not null,
  args     jsonb,
  ok       boolean not null,
  error    text
);
create index if not exists mcp_audit_at_idx on public.mcp_audit (at desc);

do $$
declare t text;
begin
  foreach t in array array['mcp_oauth_clients','mcp_oauth_requests','mcp_oauth_grants','mcp_oauth_tokens','mcp_login_attempts','mcp_audit'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
revoke all on sequence public.mcp_login_attempts_id_seq, public.mcp_audit_id_seq from anon, authenticated;

commit;
