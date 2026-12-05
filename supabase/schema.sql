-- LifeCheck schema for Supabase. Paste into the Supabase SQL editor and run
-- once (safe to re-run), then load the demo data with `npm run db:seed`.
--
-- Only the LifeCheck server talks to these tables, using the secret key,
-- which bypasses row-level security. RLS is on with no policies, so the
-- public (anon/publishable) key can read or write nothing.

create table if not exists pensioners (
  id            text primary key,              -- national ID, e.g. 63-123456-A-42
  pension_no    text not null unique,
  name          text not null,
  dob           date not null,
  district      text not null,
  phone         text not null,
  pay_point     text not null,
  last_verified date not null                  -- last proof of life before LifeCheck
);

create table if not exists agents (
  id     text primary key,                     -- AG-1021 (branch) or FA-3007 (field)
  pin    text not null,                        -- demo only: production would use real auth, never plain PINs
  name   text not null,
  branch text not null,
  lat    double precision not null,
  lng    double precision not null
);

create table if not exists verifications (
  ref            text primary key,             -- PL-2026-123456
  pensioner_id   text not null references pensioners(id) on delete cascade,
  pensioner_name text not null,
  verified_at    timestamptz not null,
  valid_until    timestamptz not null,
  channel        text not null check (channel in ('self', 'agent')),
  agent_id       text,
  review_status  text not null check (review_status in ('pending', 'auto_approved', 'approved', 'rejected')),
  risk_level     text check (risk_level in ('low', 'medium', 'high')),
  record         jsonb not null,               -- the full record the app uses
  created_at     timestamptz not null default now()
);
create index if not exists verifications_pensioner_idx on verifications (pensioner_id, verified_at desc);
create index if not exists verifications_review_idx on verifications (review_status) where review_status = 'pending';

-- Face descriptors (numbers from the on-device model), never face images.
create table if not exists face_templates (
  pensioner_id text primary key references pensioners(id) on delete cascade,
  descriptor   jsonb not null,
  enrolled_at  timestamptz not null default now()
);

create table if not exists face_failures (
  pensioner_id text primary key references pensioners(id) on delete cascade,
  count        integer not null default 0,
  updated_at   timestamptz not null default now()
);

-- SMS shown in the app (web confirmations and USSD follow-ups). Nothing is really sent.
create table if not exists sms_log (
  id      bigint generated always as identity primary key,
  channel text not null check (channel in ('web', 'ussd')),
  phone   text not null,
  body    text not null,
  sent_at timestamptz not null default now(),
  ai      jsonb
);
create index if not exists sms_log_phone_idx on sms_log (phone, sent_at desc);

create table if not exists ussd_bookings (
  ref            text primary key,
  kind           text not null check (kind in ('home_visit', 'office')),
  pensioner_id   text not null references pensioners(id) on delete cascade,
  pensioner_name text not null,
  phone          text not null,
  district       text not null,
  place          text,
  booked_at      timestamptz not null
);

create table if not exists ussd_reports (
  ref            text primary key,
  pensioner_id   text not null references pensioners(id) on delete cascade,
  pensioner_name text not null,
  phone          text not null,
  text           text not null,
  category       text not null,
  urgency        text not null check (urgency in ('urgent', 'normal')),
  summary        text not null,
  reported_at    timestamptz not null,
  ai             jsonb
);

alter table pensioners     enable row level security;
alter table agents         enable row level security;
alter table verifications  enable row level security;
alter table face_templates enable row level security;
alter table face_failures  enable row level security;
alter table sms_log        enable row level security;
alter table ussd_bookings  enable row level security;
alter table ussd_reports   enable row level security;

-- Newer Supabase projects don't grant Data API access to tables created in
-- SQL automatically. Only the server's secret key (service_role) gets access;
-- anon/authenticated (the public key) get nothing.
grant usage on schema public to service_role;
grant select, insert, update, delete on
  pensioners, agents, verifications, face_templates, face_failures, sms_log, ussd_bookings, ussd_reports
  to service_role;
grant usage, select on all sequences in schema public to service_role;
revoke all on
  pensioners, agents, verifications, face_templates, face_failures, sms_log, ussd_bookings, ussd_reports
  from anon, authenticated;

-- Make PostgREST see the new tables straight away.
notify pgrst, 'reload schema';
