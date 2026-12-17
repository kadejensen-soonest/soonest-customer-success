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
| `lib/core.js` | Shared Fathom logic: matching, filing, keyword scan, review list |
| `api/fathom-backfill.js` | Imports past Fathom calls (board button "Import past Fathom calls"); needs `FATHOM_API_KEYS` |
| `api/fathom.js` | Receives Fathom webhooks, files customer calls as notes, updates "last met", sends unmatched calls to the inbox |
| `supabase/002_files_and_fathom.sql` | File storage, meeting inbox, customer email domains |
| `vercel.json` | Keeps the site out of search engines and adds basic security headers |

## Data shape

`customers` rows: `id` (short slug like `pns`), `data` (JSON). Key fields in `data`: `name`, `stage` (Signed, Building schedule, Training, First schedule live, Live, At risk, Lost), `owner`, `health` (green / yellow / red renewal outlook, set by the team), `goLive`, `contact`, `recurring`, `checkinCadence`, `lastCheckin` (last met), `nextCheckin`, `schedules[]` (`label`, `runBy` Soonest/Group, `person`, `cadence`, `lastRun`, `nextRun`), `checklist[]`, `needs`, `instructions`, `contractStart` (first signed with us), `renewal`, `terms`, `payroll`, `suite`, `accounting`, `otherTools`, `links[]`.

`notes` rows: `id`, `customer_id`, `data` with `kind` (Note, Meeting, Call, Fathom summary, Email), `date`, `text`, `byLabel`. A Meeting, Call or Fathom summary note should also move the customer's `lastCheckin` forward.

## Never commit

The database password, the Supabase **secret** key, or the Google OAuth client secret. Those live only in Supabase and your password manager.

## Fathom calls

Each person who records calls adds a webhook in their own Fathom settings (Settings → API Access → Manage → Add Webhook) pointing to `https://soonest-customer-success.vercel.app/api/fathom`, with the summary, action items and transcript included. Each webhook's secret (`whsec_...`) goes into the Vercel environment variable `FATHOM_WEBHOOK_SECRETS`, comma-separated. `SUPABASE_SECRET_KEY` must also be set. Without any extra setup, a free keyword scan reads what the customer's own people say in the transcript and fills blank fields when it recognizes a known payroll system, accounting tool, Google vs Microsoft, or EHR, plus the main contact's email from the invite. `ANTHROPIC_API_KEY` is optional: with it, an AI read replaces the keyword scan, and each call's summary and transcript are read for details (payroll system, contacts, tools, dates). Blank fields are filled in automatically and listed on the note; changes to existing values show as suggestions to apply. The transcript itself is never stored.

Calls are matched by outside attendees' email domains (the customer's "Email domains" field), then HubSpot matches, then the meeting title. Internal-only calls are skipped. Anything unmatched shows at the top of the board to be filed by hand, and its domain is remembered.

## Importing past calls

Set `FATHOM_API_KEYS` in Vercel to each recorder's Fathom API key (Fathom → Settings → API Access → Generate API Key), comma-separated, then redeploy. On the board, click **Import past Fathom calls** and choose a start date. Calls with outside groups are filed under the matching customer or sent to the review list; internal-only calls are skipped; running it again doesn't create duplicates.

## Using the board from Claude

The board is also a Claude connector, so each teammate can read and update it from their own Claude account.

**Connect (each person, once):** open https://claude.ai/customize/connectors (Customize → Connectors) → **+** → Add custom connector, name it "Soonest Customer Success Board" and paste `https://soonest-customer-success.vercel.app/mcp`. Click Connect, sign in with your Soonest Google account (@getsoonest.com or @soonest.io) and click Allow. The same steps are under **Team playbook → Connect your Claude** on the board.

**What Claude can do:** list and search customers, read a customer's full card and notes, see what's due, add notes, update fields, tick checklist steps, update schedules, add links, add customers, file or dismiss calls waiting for review, and read or add to the team playbook. Changes are labeled "Name (via Claude)".

**Shared knowledge:** the connector gives every teammate's Claude the same rules for how the board works (`api/mcp.js`, `RULES`) plus the **Team playbook**, which anyone can edit from the board's toolbar (stored privately as `team/playbook.md` in the customer-files bucket). Edit it once and everyone's Claude follows it from their next chat.

**How sign-in works:** `api/oauth.js` and `oauth-authorize.html` implement OAuth with PKCE. Only @getsoonest.com and @soonest.io accounts signed in to the board can approve a connection. Tokens are signed with a key derived from `SUPABASE_SECRET_KEY` (or `MCP_TOKEN_SECRET` if set), last an hour, and refresh for up to 30 days of inactivity. To cut off someone's Claude access, delete their user in Supabase → Authentication → Users; it stops within an hour. Changing `MCP_TOKEN_SECRET` signs everyone out of the connector.
