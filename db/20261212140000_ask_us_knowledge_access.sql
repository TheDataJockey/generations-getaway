-- ============================================================
--  Generations Getaway LLC
--  Ask Us: stop the public anon key from reading house knowledge
--  or writing guest chat logs.
--
--  APPLY THIS IN SUPABASE BEFORE MERGING.
--  SQL Editor -> New query -> paste -> Run the whole file.
--  This pull request does not apply it. Until it runs, active
--  knowledge-base answers (which can include Wi-Fi and similar
--  house details) stay readable with the anon key.
--
--  The guest chat and the admin API use the service role, which
--  bypasses row level security, so Ask Us keeps working.
--  Safe to run more than once.
-- ============================================================

alter table public.knowledge_base enable row level security;
alter table public.knowledge_base force row level security;

alter table public.chat_logs enable row level security;
alter table public.chat_logs force row level security;

alter table public.admin_chat_logs enable row level security;
alter table public.admin_chat_logs force row level security;

-- Active answers were world-readable. Chat logs accepted inserts
-- from anyone who had the anon key.
drop policy if exists public_read_active_kb on public.knowledge_base;
drop policy if exists public_insert_chat_logs on public.chat_logs;

revoke all on table public.knowledge_base from public, anon, authenticated;
revoke all on table public.chat_logs from public, anon, authenticated;
revoke all on table public.admin_chat_logs from public, anon, authenticated;

-- The service role already has these grants and bypasses RLS.
-- Restated so a later revoke of PUBLIC does not leave the API unable to write.
grant select, insert, update, delete on table public.knowledge_base to service_role;
grant select, insert, update, delete on table public.chat_logs to service_role;
grant select, insert, update, delete on table public.admin_chat_logs to service_role;

-- True only after Resend accepts the escalation email to the owner.
-- Existing rows stay false: those questions were never emailed.
alter table public.chat_logs
  add column if not exists host_notified boolean not null default false;

comment on column public.chat_logs.host_notified is
  'True only after Resend accepted the escalation email to the owner. Does not mean a guest was emailed.';

create index if not exists chat_logs_guest_created_idx
  on public.chat_logs (guest_id, created_at desc)
  where guest_id is not null;
