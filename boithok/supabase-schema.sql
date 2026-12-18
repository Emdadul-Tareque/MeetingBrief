-- Run once in the Supabase project's SQL Editor. No service-role key is used by MeetingBrief.
begin;

create table if not exists public.meetingbrief_meetings (
  owner_id uuid not null references auth.users(id) on delete cascade,
  id text not null check (length(id) between 1 and 120),
  revision bigint not null default 1 check (revision > 0),
  write_id uuid not null,
  updated_at timestamptz not null default clock_timestamp(),
  deleted boolean not null default false,
  payload jsonb,
  primary key (owner_id, id),
  check (
    case when deleted then payload is null else
      payload is not null and jsonb_typeof(payload) = 'object'
      and payload ?& array['source','start','duration','status','entries']
      and payload->>'status' in ('ready','done')
      and (payload - array['source','start','duration','status','entries','notes','title','participants',
        'titleEdited','participantsEdited','basicNotes','outputLanguage','finished','transcriptVersion']) = '{}'::jsonb
    end
  )
);

create table if not exists public.meetingbrief_usage (
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id uuid not null,
  kind text not null check (kind in ('requests','runs')),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 8192),
  created_at timestamptz not null default clock_timestamp(),
  primary key (owner_id, id)
);
create index if not exists meetingbrief_usage_cursor on public.meetingbrief_usage (owner_id, created_at, id);

alter table public.meetingbrief_meetings enable row level security;
alter table public.meetingbrief_usage enable row level security;

drop policy if exists meetingbrief_owner_read on public.meetingbrief_meetings;
create policy meetingbrief_owner_read on public.meetingbrief_meetings for select to authenticated
  using ((select auth.uid()) = owner_id);

drop policy if exists meetingbrief_usage_read on public.meetingbrief_usage;
create policy meetingbrief_usage_read on public.meetingbrief_usage for select to authenticated
  using ((select auth.uid()) = owner_id);

drop policy if exists meetingbrief_usage_insert on public.meetingbrief_usage;
create policy meetingbrief_usage_insert on public.meetingbrief_usage for insert to authenticated
  with check ((select auth.uid()) = owner_id);

revoke all on public.meetingbrief_meetings from anon, authenticated;
revoke all on public.meetingbrief_usage from anon, authenticated;
grant select on public.meetingbrief_meetings to authenticated;
grant select on public.meetingbrief_usage to authenticated;
grant insert (id, kind, payload) on public.meetingbrief_usage to authenticated;

-- The function is the only write path for meetings. It binds every write to auth.uid()
-- and uses a compare-and-swap revision plus an idempotent per-mutation write ID.
create or replace function public.meetingbrief_commit(
  p_id text, p_expected bigint, p_write_id uuid, p_deleted boolean, p_payload jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  stored public.meetingbrief_meetings%rowtype;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_expected = 0 then
    insert into public.meetingbrief_meetings (owner_id, id, write_id, deleted, payload)
      values (actor, p_id, p_write_id, p_deleted, p_payload)
      on conflict (owner_id, id) do nothing returning * into stored;
  else
    update public.meetingbrief_meetings
      set revision = revision + 1, write_id = p_write_id, updated_at = clock_timestamp(),
          deleted = p_deleted, payload = p_payload
      where owner_id = actor and id = p_id and revision = p_expected and write_id <> p_write_id
      returning * into stored;
  end if;
  if stored.id is null then
    select * into stored from public.meetingbrief_meetings where owner_id = actor and id = p_id;
  end if;
  return jsonb_build_object(
    'ok', coalesce(stored.write_id = p_write_id, false),
    'row', case when stored.id is null then null else to_jsonb(stored) - 'owner_id' end
  );
end;
$$;

revoke all on function public.meetingbrief_commit(text, bigint, uuid, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.meetingbrief_commit(text, bigint, uuid, boolean, jsonb) to authenticated;

commit;
