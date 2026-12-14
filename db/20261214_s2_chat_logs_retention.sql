-- ============================================================
--  Generations Getaway LLC
--  S2: chat_logs cleanup and 90-day retention
--
--  ALREADY APPLIED to production (Supabase coqmjywjovlinbijyyoj)
--  on Dec 14, 2026, after Kyle approved S2 in chat
--  ("Also go ahead with S2."). This file records that SQL.
--  Merging this PR changes no code and applies nothing.
--
--  What it does:
--   1. Redacts (does not delete) the 5 old chat_logs rows from
--      before PR 12, keeping the Nov 8, 2026 open question
--      (dd6befc4-90cc-4817-80bd-aae95f4a624a) untouched.
--   2. Enables pg_cron and adds private.delete_old_chat_logs(),
--      a SECURITY DEFINER function in the non-exposed private
--      schema with an empty search_path.
--   3. Schedules it daily at 08:15 UTC (3:15 AM ET in winter,
--      4:15 AM ET during daylight saving time).
--
--  "Open question" matches the admin Open questions list exactly
--  (api/admin.js listUnanswered):
--      was_escalated = true AND resolved_at IS NULL
--  Open questions are never deleted, however old they are.
-- ============================================================

-- 1. Redact the old rows (one transaction, exact ids) ----------
begin;
update public.chat_logs set
  question = '[redacted]',
  answer = case when answer is null then null else '[redacted]' end,
  general_steps_provided = null,
  resolution_notes = null,
  guest_feedback = null,
  session_id = null,
  ip_address = null,
  user_agent = null
where id in (
  '1fbd5546-8e98-45b4-8c3b-4136e7e3456c',
  '6c232287-9375-4bfd-b49a-b1ced8005b0a',
  '3c6eb90a-418e-481d-bbeb-6972884beebb',
  'aca48341-a14e-49f3-9d1a-91822aaae8b4',
  '8fc828fa-013c-4876-91cb-54cbb699e1a5'
)
and id <> 'dd6befc4-90cc-4817-80bd-aae95f4a624a'
and created_at < '2026-12-12';
commit;

-- 2. Retention function ---------------------------------------
begin;
create extension if not exists pg_cron;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create or replace function private.delete_old_chat_logs()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  deleted_count integer;
begin
  -- Open questions, exactly as the admin Open questions list selects them
  -- (api/admin.js listUnanswered): was_escalated = true AND resolved_at IS NULL.
  -- Those are never deleted, however old. Everything else older than 90 days
  -- (answered by the knowledge base or AI, or escalated and resolved) is deleted.
  delete from public.chat_logs
  where created_at < now() - interval '90 days'
    and not (coalesce(was_escalated, false) = true and resolved_at is null);
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke all on function private.delete_old_chat_logs() from public, anon, authenticated;

-- 3. Daily schedule (08:15 UTC) -------------------------------
select cron.schedule('chat_logs_delete_closed_older_than_90d', '15 8 * * *', 'select private.delete_old_chat_logs();');
commit;

-- Checks (read-only) ------------------------------------------
-- select jobid, jobname, schedule, command, active from cron.job;
-- select id, created_at from chat_logs
--   where was_escalated = true and resolved_at is null
--   order by created_at desc limit 20;
--
-- To stop the daily delete:
--   select cron.unschedule('chat_logs_delete_closed_older_than_90d');
