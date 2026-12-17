-- Lets the site's server (Fathom receiver and the Claude connector) read and write the board.
-- The server uses the Supabase secret key, which acts as service_role. Browsers still go through
-- the @getsoonest.com row level security rules in schema.sql.
grant select, insert, update, delete on public.customers, public.notes, public.meeting_inbox to service_role;
