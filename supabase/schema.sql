-- Soonest customer success board: tables and security.
-- Only signed-in users with an @getsoonest.com or @soonest.io email can read or change anything.

create table if not exists public.customers (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.notes (
  id text primary key,
  customer_id text not null references public.customers(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists notes_customer_id_idx on public.notes (customer_id);

create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists customers_touch on public.customers;
create trigger customers_touch before update on public.customers
  for each row execute function public.touch_updated_at();

create or replace function public.is_soonest_team() returns boolean
language sql stable set search_path = '' as $$
  select split_part(lower(coalesce(auth.jwt() ->> 'email', '')), '@', 2) in ('getsoonest.com', 'soonest.io')
$$;

alter table public.customers enable row level security;
alter table public.notes enable row level security;

drop policy if exists "team reads customers" on public.customers;
drop policy if exists "team adds customers" on public.customers;
drop policy if exists "team edits customers" on public.customers;
drop policy if exists "team deletes customers" on public.customers;
create policy "team reads customers" on public.customers for select to authenticated using (public.is_soonest_team());
create policy "team adds customers" on public.customers for insert to authenticated with check (public.is_soonest_team());
create policy "team edits customers" on public.customers for update to authenticated using (public.is_soonest_team()) with check (public.is_soonest_team());
create policy "team deletes customers" on public.customers for delete to authenticated using (public.is_soonest_team());

drop policy if exists "team reads notes" on public.notes;
drop policy if exists "team adds notes" on public.notes;
drop policy if exists "team edits notes" on public.notes;
drop policy if exists "team deletes notes" on public.notes;
create policy "team reads notes" on public.notes for select to authenticated using (public.is_soonest_team());
create policy "team adds notes" on public.notes for insert to authenticated with check (public.is_soonest_team());
create policy "team edits notes" on public.notes for update to authenticated using (public.is_soonest_team()) with check (public.is_soonest_team());
create policy "team deletes notes" on public.notes for delete to authenticated using (public.is_soonest_team());

revoke all on public.customers, public.notes from anon;
grant select, insert, update, delete on public.customers, public.notes to authenticated;

-- Live updates between teammates' open tabs
do $$ begin
  begin alter publication supabase_realtime add table public.customers; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.notes; exception when duplicate_object then null; end;
end $$;
