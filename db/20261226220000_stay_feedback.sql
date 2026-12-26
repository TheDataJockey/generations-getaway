-- ============================================================
--  Generations Getaway LLC
--  Stay feedback from the guest portal Checkout tab.
--
--  APPLY THIS IN SUPABASE BEFORE MERGING / AT DEPLOY.
--  SQL Editor -> New query -> paste -> Run the whole file.
--  This pull request does not apply it. Until it runs, the
--  Checkout tab cannot save feedback and the admin Stay Feedback
--  page reports that the database update is still needed.
--
--  The guest and admin APIs use the service role, which bypasses
--  row level security. anon and authenticated get no privileges
--  and no RLS policy, so the Data API cannot read ratings or
--  comments. Safe to run more than once.
-- ============================================================

create table if not exists public.stay_feedback (
  id                   bigint generated always as identity primary key,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  guest_id             uuid not null references public.guests (id) on delete cascade,
  booking_id           uuid not null references public.bookings (id) on delete cascade,
  ease_rating          smallint not null,
  experience_rating    smallint not null,
  cleanliness_rating   smallint not null,
  comments             text,
  constraint stay_feedback_booking_key unique (booking_id),
  constraint stay_feedback_ease_rating_check
    check (ease_rating between 1 and 5),
  constraint stay_feedback_experience_rating_check
    check (experience_rating between 1 and 5),
  constraint stay_feedback_cleanliness_rating_check
    check (cleanliness_rating between 1 and 5),
  constraint stay_feedback_comments_len_check
    check (comments is null or char_length(comments) <= 2000)
);

comment on table public.stay_feedback is
  'One stay-feedback row per reservation. Guest portal writes it; admin dashboard reads it. Service role only.';

comment on column public.stay_feedback.ease_rating is
  '1-5: overall ease of staying.';
comment on column public.stay_feedback.experience_rating is
  '1-5: overall experience.';
comment on column public.stay_feedback.cleanliness_rating is
  '1-5: clean and comfortable.';
comment on column public.stay_feedback.comments is
  'Optional guest comments. Empty submissions are stored as null.';

create index if not exists stay_feedback_guest_id_idx
  on public.stay_feedback (guest_id);

create index if not exists stay_feedback_created_at_idx
  on public.stay_feedback (created_at desc);

alter table public.stay_feedback enable row level security;
alter table public.stay_feedback force row level security;

-- No policies. Default deny for every role that does not bypass RLS.
revoke all on table public.stay_feedback from public, anon, authenticated;
revoke all on sequence public.stay_feedback_id_seq from public, anon, authenticated;

grant select, insert, update on table public.stay_feedback to service_role;
grant usage, select on sequence public.stay_feedback_id_seq to service_role;
