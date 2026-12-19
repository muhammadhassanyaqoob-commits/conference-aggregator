-- ============================================================
-- Conference alerts — subscriber table
-- Paste this whole file into Supabase → SQL Editor → New query → Run.
-- Safe to run twice.
-- ============================================================

create extension if not exists pgcrypto;

create table if not exists public.subscribers (
  id               uuid primary key default gen_random_uuid(),
  email            text        not null,
  name             text,
  affiliation      text,
  discipline       int,
  keywords         text[]      not null default '{}',
  lang             text        not null default 'zh',
  status           text        not null default 'active',   -- active | unsubscribed
  token            uuid        not null default gen_random_uuid(),
  source           text        default 'web',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  last_notified_at timestamptz
);

-- one row per address, case-insensitive
create unique index if not exists subscribers_email_key on public.subscribers (lower(email));

-- ---------- row level security ----------
alter table public.subscribers enable row level security;

-- anonymous visitors may only INSERT a live subscription; no reading, updating or deleting
drop policy if exists "public signup" on public.subscribers;
create policy "public signup"
  on public.subscribers
  for insert
  to anon
  with check (status = 'active');

-- ---------- unsubscribe by token (?token=… in the mail) ----------
create or replace function public.unsubscribe(p_token uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.subscribers
     set status = 'unsubscribed', updated_at = now()
   where token = p_token
     and status <> 'unsubscribed';
  return found;
end $$;

revoke all on function public.unsubscribe(uuid) from public;
grant execute on function public.unsubscribe(uuid) to anon;

-- ---------- re-submitting the same email refreshes the row ----------
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists subscribers_touch on public.subscribers;
create trigger subscribers_touch before update on public.subscribers
for each row execute function public.touch_updated_at();

-- ---------- admin view (SQL editor only, not exposed to anon) ----------
create or replace view public.subscribers_admin
with (security_invoker = true) as
select email, name, affiliation, discipline, keywords, lang, status,
       created_at, last_notified_at
  from public.subscribers
 order by created_at desc;

-- ---------- handy exports ----------
-- counts by discipline:
--   select discipline, count(*) from public.subscribers where status='active' group by 1 order by 2 desc;
-- keyword frequency:
--   select k, count(*) from public.subscribers, unnest(keywords) k where status='active' group by 1 order by 2 desc limit 40;
