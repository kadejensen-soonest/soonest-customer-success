-- File uploads, unmatched Fathom calls, and email domains for call matching.

-- Calls from Fathom that couldn't be matched to a customer yet
create table if not exists public.meeting_inbox (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.meeting_inbox enable row level security;
drop policy if exists "team reads inbox" on public.meeting_inbox;
drop policy if exists "team edits inbox" on public.meeting_inbox;
drop policy if exists "team deletes inbox" on public.meeting_inbox;
create policy "team reads inbox" on public.meeting_inbox for select to authenticated using (public.is_soonest_team());
create policy "team edits inbox" on public.meeting_inbox for update to authenticated using (public.is_soonest_team()) with check (public.is_soonest_team());
create policy "team deletes inbox" on public.meeting_inbox for delete to authenticated using (public.is_soonest_team());
revoke all on public.meeting_inbox from anon;
grant select, update, delete on public.meeting_inbox to authenticated;
do $$ begin
  begin alter publication supabase_realtime add table public.meeting_inbox; exception when duplicate_object then null; end;
end $$;

-- Private file storage, readable and writable only by the Soonest team
insert into storage.buckets (id, name, public, file_size_limit)
values ('customer-files', 'customer-files', false, 52428800)
on conflict (id) do nothing;

drop policy if exists "team reads customer files" on storage.objects;
drop policy if exists "team uploads customer files" on storage.objects;
drop policy if exists "team updates customer files" on storage.objects;
drop policy if exists "team deletes customer files" on storage.objects;
create policy "team reads customer files" on storage.objects for select to authenticated using (bucket_id = 'customer-files' and public.is_soonest_team());
create policy "team uploads customer files" on storage.objects for insert to authenticated with check (bucket_id = 'customer-files' and public.is_soonest_team());
create policy "team updates customer files" on storage.objects for update to authenticated using (bucket_id = 'customer-files' and public.is_soonest_team()) with check (bucket_id = 'customer-files' and public.is_soonest_team());
create policy "team deletes customer files" on storage.objects for delete to authenticated using (bucket_id = 'customer-files' and public.is_soonest_team());

-- Email domains used to match Fathom calls to customers (from HubSpot company records)
update public.customers set data = data || jsonb_build_object('domains', v.d)
from (values
  ('pns', 'pnskids1.com'),
  ('forest-hills', 'foresthillspediatrics.com'),
  ('healthfront', 'healthfrontnm.com'),
  ('purepediatrics', 'purepediatrics.com'),
  ('my-urgent-care', 'myurgentcaretx.com'),
  ('house-of-hearing', 'thehouseofhearing.com'),
  ('retinal-consultants', 'retinalmd.com'),
  ('uep', 'utahep.com')
) as v(id, d)
where customers.id = v.id and coalesce(customers.data->>'domains', '') = '';

select id, data->>'domains' as domains from public.customers order by id;
