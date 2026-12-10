-- ============================================================
--  Generations Getaway LLC
--  Airbnb $0 bookings + guest portal sign-in log
--
--  Run ONCE in Supabase: SQL Editor -> New query -> paste -> Run.
--  Do this before deploying the code that writes payment_status
--  'external' or a guest with no email. Until then, saving an
--  Airbnb booking or opening the sign-in log will say this file
--  still needs to be applied.
--
--  This does not send email, create a booking, or charge anyone.
--  The only existing rows it touches are Airbnb-source stays that
--  are already $0, with nothing received and no Stripe link: their
--  payment_status becomes 'external' so the dashboard stops calling
--  them unpaid. Guest names, emails, and amounts are not rewritten.
-- ============================================================

-- ── 1. Email may be blank on a guest ─────────────────────────
-- guests.email is UNIQUE and was NOT NULL. Postgres unique indexes
-- allow many NULLs, so each Airbnb guest with no address gets their
-- own row instead of collapsing into one shared inbox.
alter table public.guests alter column email drop not null;

comment on column public.guests.email is
  'Guest email. Null when an Airbnb booking was entered with no address or with the shared placeholder inbox. Never store airbnb@generationsgetawayfl.com — that address is not a guest.';

-- ── 2. Payment status for money Airbnb already collected ─────
-- 'external' means the channel collected the stay. It is not
-- 'pending' (which looks unpaid) and not 'paid' (which means we
-- received the money and a refund button would appear).
alter table public.bookings drop constraint if exists bookings_payment_status_check;

alter table public.bookings add constraint bookings_payment_status_check
  check (payment_status = any (array[
    'pending'::text,
    'partial'::text,
    'paid'::text,
    'refunded'::text,
    'comped'::text,
    'external'::text
  ]));

-- Hand-zeroed Airbnb stays (payment_status left as 'pending') are
-- marked collected-by-Airbnb. A direct inquiry that only heard about
-- the house on Airbnb still has a total, so this does not match it.
update public.bookings
   set payment_status = 'external',
       payment_method = coalesce(payment_method, 'airbnb')
 where booking_source = 'airbnb'
   and payment_status = 'pending'
   and coalesce(quoted_total, total_amount, 0) = 0
   and coalesce(amount_received, 0) = 0
   and stripe_payment_link_url is null;

-- ── 3. Guest portal sign-in attempts ─────────────────────────
-- Written only by the server (service role) from api/guest-auth.js.
-- No PIN, no session token, no password. History starts when this
-- statement commits — older sign-ins are not backfilled.
--
-- anon and authenticated get no privileges and no RLS policy, so the
-- Data API cannot read guest names, reservation numbers, or IPs.
-- service_role bypasses RLS and is what the admin API uses.
create table if not exists public.portal_sign_in_attempts (
  id                   bigint generated always as identity primary key,
  created_at           timestamptz not null default now(),
  success              boolean not null,
  failure_reason       text,
  guest_id             uuid references public.guests (id) on delete set null,
  guest_name           text,
  attempted_last_name  text,
  booking_id           uuid references public.bookings (id) on delete set null,
  reservation_number   text,
  ip_address           text,
  user_agent           text,
  constraint portal_sign_in_attempts_reason_check check (
    failure_reason is null
    or failure_reason = any (array[
      'unknown_guest'::text,
      'bad_pin'::text,
      'locked'::text,
      'blacklisted'::text,
      'pin_expired'::text,
      'rate_limited'::text,
      'invalid_input'::text
    ])
  ),
  constraint portal_sign_in_attempts_outcome_check check (
    (success and failure_reason is null) or (not success)
  )
);

comment on table public.portal_sign_in_attempts is
  'Guest portal sign-in attempts. Admin-only via the service role. Does not store PINs or session tokens. Rows begin when this migration is applied.';

create index if not exists portal_sign_in_attempts_created_at_idx
  on public.portal_sign_in_attempts (created_at desc);

create index if not exists portal_sign_in_attempts_guest_id_idx
  on public.portal_sign_in_attempts (guest_id);

create index if not exists portal_sign_in_attempts_reservation_idx
  on public.portal_sign_in_attempts (reservation_number);

alter table public.portal_sign_in_attempts enable row level security;
alter table public.portal_sign_in_attempts force row level security;

-- No policies. Default deny for every role that does not bypass RLS.
revoke all on table public.portal_sign_in_attempts from public, anon, authenticated;
revoke all on sequence public.portal_sign_in_attempts_id_seq from public, anon, authenticated;

grant select, insert on table public.portal_sign_in_attempts to service_role;
grant usage, select on sequence public.portal_sign_in_attempts_id_seq to service_role;
