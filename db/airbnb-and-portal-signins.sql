-- ============================================================
--  Generations Getaway LLC
--  Airbnb $0 bookings, portal sign-in log, customer numbers,
--  and the possible-duplicate queue.
--
--  Run ONCE in Supabase: SQL Editor -> New query -> paste -> Run
--  the whole file. Do this before deploying. Until then, a new
--  Airbnb booking cannot be saved, and customer numbers are not
--  assigned. The script is safe to run a second time: it only
--  fills blank customer numbers and does not reissue old ones.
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
  customer_number      text,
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

-- If an earlier draft of this file already created the table, add the
-- customer number column the sign-in list displays.
alter table public.portal_sign_in_attempts
  add column if not exists customer_number text;

-- ── 4. Customer numbers ──────────────────────────────────────
-- GG-C-0001, GG-C-0002, … one sequence for the life of the
-- property. The uuid primary key and every foreign key stay as
-- they are. This number is what admin screens show.
--
-- The sequence only increases. Merging two guests keeps both
-- numbers on their rows (the one that was not chosen stays on the
-- retired row), so a number is never issued again.
create sequence if not exists public.guest_customer_number_seq as bigint;

alter table public.guests
  add column if not exists customer_number text;

alter table public.guests
  add column if not exists merged_into_guest_id uuid;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'guests_merged_into_guest_id_fkey'
  ) then
    alter table public.guests
      add constraint guests_merged_into_guest_id_fkey
      foreign key (merged_into_guest_id) references public.guests (id);
  end if;
end $$;

-- Same person for duplicate checks: lower case, single spaces.
-- Blank first or last name does not match anyone.
alter table public.guests
  add column if not exists name_key text
  generated always as (
    case
      when length(btrim(first_name)) = 0
        or length(btrim(coalesce(last_name, ''))) = 0 then null
      else lower(regexp_replace(btrim(first_name) || ' ' || btrim(last_name), '\s+', ' ', 'g'))
    end
  ) stored;

-- Numbers for people who already exist, oldest first.
-- A second run only fills blanks and continues after the highest
-- number already issued.
with ranked as (
  select id,
         row_number() over (order by created_at asc, id asc)
         + coalesce((
             select max((substring(customer_number from 6))::int)
             from public.guests
             where customer_number ~ '^GG-C-[0-9]+$'
           ), 0) as n
  from public.guests
  where customer_number is null
)
update public.guests g
   set customer_number = 'GG-C-' || lpad(ranked.n::text, 4, '0')
  from ranked
 where g.id = ranked.id;

do $$
declare
  max_n int;
begin
  select max((substring(customer_number from 6))::int)
    into max_n
    from public.guests
   where customer_number ~ '^GG-C-[0-9]+$';

  if max_n is null then
    perform setval('public.guest_customer_number_seq', 1, false);
  else
    perform setval('public.guest_customer_number_seq', max_n, true);
  end if;
end $$;

alter table public.guests alter column customer_number set not null;

create unique index if not exists guests_customer_number_key
  on public.guests (customer_number);

create index if not exists guests_name_key_idx
  on public.guests (name_key);

create or replace function public.guests_set_customer_number()
returns trigger
language plpgsql
as $$
begin
  if new.customer_number is null or btrim(new.customer_number) = '' then
    new.customer_number :=
      'GG-C-' || lpad(nextval('public.guest_customer_number_seq')::text, 4, '0');
  end if;
  return new;
end;
$$;

drop trigger if exists guests_set_customer_number on public.guests;
create trigger guests_set_customer_number
  before insert on public.guests
  for each row
  execute function public.guests_set_customer_number();

revoke all on function public.guests_set_customer_number() from public, anon, authenticated;
grant execute on function public.guests_set_customer_number() to service_role;
revoke all on sequence public.guest_customer_number_seq from public, anon, authenticated;
grant usage, select on sequence public.guest_customer_number_seq to service_role;

comment on column public.guests.customer_number is
  'Admin-only id GG-C-0001. Never shown to guests, never put in guest email, the portal, or Stripe. Assigned from guest_customer_number_seq. Never reused, including after a merge.';

-- Guests and the public anon key cannot read this column, even if a
-- later row policy lets them see the rest of the guest row. The admin
-- API uses the service role, which is not revoked here.
revoke select (customer_number) on table public.guests from anon, authenticated;

-- ── 5. Possible-duplicate review ─────────────────────────────
-- One row per pair. Dismissed and merged rows stay, so the same
-- pair is not filed again. anon and authenticated have no access.
create table if not exists public.guest_duplicate_reviews (
  id             bigint generated always as identity primary key,
  created_at     timestamptz not null default now(),
  guest_a_id     uuid not null references public.guests (id),
  guest_b_id     uuid not null references public.guests (id),
  status         text not null default 'open',
  match_reason   text not null default 'name',
  resolved_at    timestamptz,
  resolved_by    text,
  kept_guest_id  uuid references public.guests (id),
  constraint guest_duplicate_reviews_pair_order check (guest_a_id < guest_b_id),
  constraint guest_duplicate_reviews_status_check check (
    status = any (array['open'::text, 'merged'::text, 'dismissed'::text])
  ),
  constraint guest_duplicate_reviews_pair_key unique (guest_a_id, guest_b_id)
);

comment on table public.guest_duplicate_reviews is
  'Same-name guests waiting for Kyle to merge them or mark them as different people. Admin-only via the service role.';

create index if not exists guest_duplicate_reviews_status_idx
  on public.guest_duplicate_reviews (status, created_at desc);

alter table public.guest_duplicate_reviews enable row level security;
alter table public.guest_duplicate_reviews force row level security;

revoke all on table public.guest_duplicate_reviews from public, anon, authenticated;
revoke all on sequence public.guest_duplicate_reviews_id_seq from public, anon, authenticated;
grant select, insert, update on table public.guest_duplicate_reviews to service_role;
grant usage, select on sequence public.guest_duplicate_reviews_id_seq to service_role;

-- Existing guests who already share a name. Email is not involved.
insert into public.guest_duplicate_reviews (guest_a_id, guest_b_id, status, match_reason)
select a.id, b.id, 'open', 'name'
  from public.guests a
  join public.guests b
    on a.name_key = b.name_key
   and a.id < b.id
   and a.name_key is not null
   and a.merged_into_guest_id is null
   and b.merged_into_guest_id is null
on conflict (guest_a_id, guest_b_id) do nothing;

-- ── 6. Party rows can point at a customer ────────────────────
-- An additional person whose real email already belongs to a
-- customer is linked here instead of becoming a second guest.
do $$
begin
  if to_regclass('public.booking_guests') is not null
     and not exists (
       select 1 from information_schema.columns
       where table_schema = 'public'
         and table_name = 'booking_guests'
         and column_name = 'guest_id'
     ) then
    alter table public.booking_guests
      add column guest_id uuid references public.guests (id) on delete set null;
    create index booking_guests_guest_id_idx on public.booking_guests (guest_id);
  end if;
end $$;
