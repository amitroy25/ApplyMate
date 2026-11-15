create table if not exists public.gmail_oauth_tokens (
  user_id uuid primary key references auth.users (id) on delete cascade,
  refresh_token text not null,
  updated_at timestamptz not null default now()
);

alter table public.gmail_oauth_tokens enable row level security;

revoke all on table public.gmail_oauth_tokens from anon, authenticated;
grant all on table public.gmail_oauth_tokens to service_role;
