-- Let @soonest.io Google accounts use the board too (alongside @getsoonest.com).
create or replace function public.is_soonest_team() returns boolean
language sql stable set search_path = '' as $$
  select split_part(lower(coalesce(auth.jwt() ->> 'email', '')), '@', 2) in ('getsoonest.com', 'soonest.io')
$$;
