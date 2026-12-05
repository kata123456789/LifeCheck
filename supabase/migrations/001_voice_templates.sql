-- Migration: add voice_templates table and allow 'voice' channel in verifications.
-- Run this in your Supabase SQL Editor.

create table if not exists voice_templates (
  pensioner_id text primary key references pensioners(id) on delete cascade,
  embedding    jsonb not null,
  enrolled_by  text,
  enrolled_at  timestamptz not null default now()
);

alter table voice_templates enable row level security;
revoke all on voice_templates from anon, authenticated;
grant select, insert, update, delete on voice_templates to service_role;

-- Allow 'voice' channel in verifications alongside 'self' and 'agent'
alter table verifications drop constraint if exists verifications_channel_check;
alter table verifications add constraint verifications_channel_check
  check (channel in ('self', 'agent', 'voice'));

-- Make PostgREST see the new table immediately.
notify pgrst, 'reload schema';
