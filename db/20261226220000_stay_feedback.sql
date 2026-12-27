-- ============================================================
--  Generations Getaway LLC
--  Stay feedback from the guest portal Checkout tab.
--
--  APPLY THIS IN SUPABASE BEFORE OR AT DEPLOY.
--  SQL Editor -> New query -> paste -> Run the whole file.
--  This pull request does not apply it. Until it runs, the
--  Checkout tab cannot save ratings and the admin Stay Feedback
--  page reports that the table is missing.
--
--  One row per reservation. A guest who submits again updates
--  that same row. The guest portal and admin API use the
--  service role, which bypasses row level security.
--  anon and authenticated get no privileges and no policy.
--  Safe to run more than once.
-- ============================================================

create table if not exists public.stay_feedback (
  id                  bigint generated always as identity primary key,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  guest_id            uuid not null references public.guests (id) on delete cascade,
  booking_id          uuid not null references public.bookings (id) on delete cascade,
  ease_rating         smallint not null,
  experience_rating   smallint not null,
  comfort_rating      smallint not null,
  comments            text,
  constraint stay_feedback_booking_id_key unique (booking_id),
  constraint stay_feedback_ease_rating_check
    check (ease_rating between 1 and 5),
  constraint stay_feedback_experience_rating_check
    check (experience_rating between 1 and 5),
  constraint stay_feedback_comfort_rating_check
    check (comfort_rating between 1 and 5),
  constraint stay_feedback_comments_len_check
    check (comments is null or char_length(comments) <= 2000)
);

comment on table public.stay_feedback is
  'Guest stay ratings from the portal Checkout tab. One row per booking. Admin-only via the service role.';

comment on column public.stay_feedback.ease_rating is
  'Overall ease of staying, 1 to 5.';
comment on column public.stay_feedback.experience_rating is
  'Overall experience, 1 to 5.';
comment on column public.stay_feedback.comfort_rating is
  'Clean and comfortable, 1 to 5.';
comment on column public.stay_feedback.comments is
  'Optional guest comments. Empty comments are stored as null.';

create index if not exists stay_feedback_guest_id_idx
  on public.stay_feedback (guest_id);

create index if not exists stay_feedback_updated_at_idx
  on public.stay_feedback (updated_at desc);

create or replace function public.stay_feedback_set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists stay_feedback_set_updated_at on public.stay_feedback;
create trigger stay_feedback_set_updated_at
  before update on public.stay_feedback
  for each row
  execute function public.stay_feedback_set_updated_at();

revoke all on function public.stay_feedback_set_updated_at() from public, anon, authenticated;
grant execute on function public.stay_feedback_set_updated_at() to service_role;

alter table public.stay_feedback enable row level security;
alter table public.stay_feedback force row level security;

-- No policies. Default deny for every role that does not bypass RLS.
revoke all on table public.stay_feedback from public, anon, authenticated;
revoke all on sequence public.stay_feedback_id_seq from public, anon, authenticated;

grant select, insert, update, delete on table public.stay_feedback to service_role;
grant usage, select on sequence public.stay_feedback_id_seq to service_role;
