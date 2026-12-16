# Soonest customer success board

Internal tool for tracking every Soonest customer's onboarding, schedule runs, meetings and renewals. It is not linked from soonest.io.

- **Site:** a static page (`index.html` + `config.js`) hosted on Vercel. There's no build step.
- **Login and data:** Supabase. Only Google accounts ending in `@getsoonest.com` can sign in, and the database rules in `supabase/schema.sql` refuse everyone else even if they somehow get a session.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The board: stage columns, drag and drop, customer panel, notes |
| `config.js` | Supabase project URL and **publishable** key (safe to be public; security comes from the database rules) |
| `supabase/schema.sql` | Tables, `@getsoonest.com`-only security rules, live updates |
| `supabase/seed.sql` | The starting customer list |
| `vercel.json` | Keeps the site out of search engines and adds basic security headers |

## Data shape

`customers` rows: `id` (short slug like `pns`), `data` (JSON). Key fields in `data`: `name`, `stage` (Signed, Building schedule, Training, First schedule live, Live, At risk, Lost), `owner`, `health` (green / yellow / red renewal outlook, set by the team), `goLive`, `contact`, `recurring`, `checkinCadence`, `lastCheckin` (last met), `nextCheckin`, `schedules[]` (`label`, `runBy` Soonest/Group, `person`, `cadence`, `lastRun`, `nextRun`), `checklist[]`, `needs`, `instructions`, `contractStart` (first signed with us), `renewal`, `terms`, `payroll`, `suite`, `accounting`, `otherTools`, `links[]`.

`notes` rows: `id`, `customer_id`, `data` with `kind` (Note, Meeting, Call, Fathom summary, Email), `date`, `text`, `byLabel`. A Meeting, Call or Fathom summary note should also move the customer's `lastCheckin` forward.

## Never commit

The database password, the Supabase **secret** key, or the Google OAuth client secret. Those live only in Supabase and your password manager.
