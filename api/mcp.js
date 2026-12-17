// The Claude connector (remote MCP server, Streamable HTTP, JSON responses).
// Public address: https://soonest-customer-success.vercel.app/mcp
// Each teammate adds it in Claude (Customize -> Connectors -> Add custom connector) and signs in
// with their Soonest Google account. See lib/auth.js for sign-in, lib/board.js for actions.
import { read, isTeam } from "../lib/auth.js";
import * as B from "../lib/board.js";

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-expose-headers": "www-authenticate" };

const RULES = `This connector is the Soonest customer success board: the team's shared record of every customer's onboarding and account health. Soonest sells healthcare staff scheduling software. The team is Kade, Hugo and Jason.

How the board works:
- Stages, in order: ${B.STAGES.join(" → ")}. Prospects and Lost are hidden on the board by default.
- Owner is who on our team looks after the customer (${B.OWNERS.join(", ")}).
- Renewal outlook dot: green (likely to renew), yellow (watch), red (renewal at risk). Only set red when the person explicitly asks for it. Never infer red.
- Onboarding checklist (the blue progress bar on each card). Default steps: ${B.STEPS.join("; ")}.
- Schedules: who builds and publishes each of the customer's staff schedules. runBy "Soonest" means our team runs it; "Group" means the customer's own person runs it and we confirm.
- Meetings: lastCheckin is when we last met; nextCheckin is the next meeting. Fathom call recordings are filed automatically as "Fathom summary" notes. Calls that couldn't be matched wait in "calls to review".
- Notes: "Note" is internal; "Meeting", "Call" and "Fathom summary" count as meetings and move "last met" forward.

How to work with it:
- Read before you write. Look the customer up first, and confirm you have the right one when the name is ambiguous.
- Only fill in or change what the person asked for, or what a call or email clearly states. Don't overwrite a stage, owner or outlook the team set unless asked.
- When you update the board from a call, email or document, say what you changed, and add a short note summarizing the source so the history explains the change.
- Dates are YYYY-MM-DD in Mountain time.
- Everything you add is labeled with the signed-in teammate's name.
- The team playbook (below, and via get_playbook) holds the team's own conventions. Follow it, and if someone asks you to remember a team-wide practice, add it with update_playbook.`;

const S = (props, required = []) => ({ type: "object", properties: props, required, additionalProperties: false });
const str = d => ({ type: "string", description: d });
const CUST = str("Customer name, alias (e.g. PNS) or id");
const TOOLS = [
  { name: "list_customers", title: "List customers", description: "List customers on the board with stage, owner, renewal outlook, contact, last/next meeting, go-live, renewal and checklist progress. Filters are optional; search also looks through notes.",
    inputSchema: S({ search: str("Text to look for in names, contacts, tools, needs and notes"), stage: { type: "string", enum: B.STAGES }, owner: { type: "string", enum: B.OWNERS },
      include_prospects: { type: "boolean", description: "Include the Prospect stage (hidden by default)" }, include_lost: { type: "boolean", description: "Include Lost customers" } }),
    annotations: { readOnlyHint: true }, run: a => B.listCustomers(a) },
  { name: "get_customer", title: "Get customer", description: "Everything on one customer's card (contact, deal terms, tools, schedules, checklist, links) plus their notes and meeting summaries, newest first.",
    inputSchema: S({ customer: CUST, notes_limit: { type: "integer", minimum: 0, maximum: 100, description: "How many notes to include (default 15)" } }, ["customer"]),
    annotations: { readOnlyHint: true }, run: a => B.getCustomer(a) },
  { name: "whats_due", title: "What's due", description: "Upcoming and overdue items across customers: schedule runs, meetings, go-lives, renewals, and customers with no meeting in 30+ days. Same as the board's due-soon strip.",
    inputSchema: S({ days: { type: "integer", minimum: 1, maximum: 120, description: "Look-ahead window in days (default 14)" } }),
    annotations: { readOnlyHint: true }, run: a => B.whatsDue(a) },
  { name: "add_note", title: "Add note", description: "Add a note to a customer's history. Use kind Meeting/Call/Email for interactions with the customer (Meeting and Call also update 'last met'); Note for internal notes.",
    inputSchema: S({ customer: CUST, text: str("The note"), kind: { type: "string", enum: B.NOTE_KINDS, description: "Default Note" }, date: str("YYYY-MM-DD, default today") }, ["customer", "text"]),
    annotations: { readOnlyHint: false, destructiveHint: false }, run: (a, who) => B.addNote(a, who) },
  { name: "update_customer", title: "Update customer", description: `Change fields on a customer's card. changes is an object of field → value; use "" to clear. Fields: ${Object.entries(B.FIELDS).map(([k, v]) => Array.isArray(v) ? `${k} (${v.join("/")})` : v === "date" ? `${k} (date)` : k).join(", ")}. Shows before → after.`,
    inputSchema: S({ customer: CUST, changes: { type: "object", description: "Field → new value", additionalProperties: { type: "string" } } }, ["customer", "changes"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }, run: a => B.updateCustomer(a) },
  { name: "set_checklist_step", title: "Tick checklist step", description: "Mark an onboarding checklist step done or not done (by step text or number). Set add_if_missing to add a new step.",
    inputSchema: S({ customer: CUST, step: str("Step text (e.g. 'Admins trained') or its number"), done: { type: "boolean", description: "Default true" }, add_if_missing: { type: "boolean" } }, ["customer", "step"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }, run: a => B.setChecklist(a) },
  { name: "update_schedule", title: "Update schedule", description: "Update who runs one of a customer's staff schedules and when: label, runBy (Soonest/Group), person, cadence, lastRun, nextRun. Pick the schedule by label or number, or set add_new.",
    inputSchema: S({ customer: CUST, schedule: str("Schedule label or number; optional if there's only one"), add_new: { type: "boolean" },
      changes: { type: "object", additionalProperties: { type: "string" }, description: "Field → value" } }, ["customer", "changes"]),
    annotations: { readOnlyHint: false, destructiveHint: false }, run: a => B.updateSchedule(a) },
  { name: "add_link", title: "Add link", description: "Attach a link (e.g. a Google Drive file) to a customer's Links & files.",
    inputSchema: S({ customer: CUST, label: str("What it is"), url: str("https:// address") }, ["customer", "url"]),
    annotations: { readOnlyHint: false, destructiveHint: false }, run: a => B.addLink(a) },
  { name: "add_customer", title: "Add customer", description: "Add a new customer or prospect to the board with the standard onboarding checklist. Check list_customers first so you don't create a duplicate.",
    inputSchema: S({ name: str("Organization name"), stage: { type: "string", enum: B.STAGES, description: "Default Signed; use Prospect for prospects" }, owner: { type: "string", enum: B.OWNERS },
      "contact.name": str("Main contact"), "contact.email": str("Contact email"), domains: str("Their email domain(s), for matching Fathom calls") }, ["name"]),
    annotations: { readOnlyHint: false, destructiveHint: false }, run: a => B.addCustomer(a) },
  { name: "list_calls_to_review", title: "Calls to review", description: "Fathom calls that couldn't be matched to a customer automatically, with attendees and summary.",
    inputSchema: S({}), annotations: { readOnlyHint: true }, run: () => B.listCalls() },
  { name: "file_call", title: "File call", description: "File a waiting Fathom call under a customer (adds its summary to their history, updates 'last met', and learns their email domain).",
    inputSchema: S({ call_id: str("From list_calls_to_review"), customer: CUST }, ["call_id", "customer"]),
    annotations: { readOnlyHint: false, destructiveHint: false }, run: a => B.fileCall(a) },
  { name: "dismiss_call", title: "Dismiss call", description: "Remove a waiting Fathom call from the review list as not relevant (e.g. not a customer call). Confirm with the person first.",
    inputSchema: S({ call_id: str("From list_calls_to_review") }, ["call_id"]),
    annotations: { readOnlyHint: false, destructiveHint: true }, run: a => B.dismissCall(a) },
  { name: "get_playbook", title: "Team playbook", description: "The team's shared playbook: conventions, processes and customer quirks everyone's Claude should follow.",
    inputSchema: S({}), annotations: { readOnlyHint: true }, run: async () => (await B.getPlaybook()) || "The playbook is empty so far." },
  { name: "update_playbook", title: "Update playbook", description: "Add to (default) or replace the team playbook. Use when someone asks to record a team-wide practice. Replacing rewrites it for everyone, so only do that when asked and after reading it.",
    inputSchema: S({ text: str("Markdown to add, or the full new playbook"), mode: { type: "string", enum: ["append", "replace"] } }, ["text"]),
    annotations: { readOnlyHint: false, destructiveHint: false }, run: (a, who) => B.savePlaybook(a, who) }
];

const resp = (status, body, extra = {}) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { ...(body == null ? {} : { "content-type": "application/json" }), ...cors, ...extra } });

function unauthorized(request) {
  const u = new URL(request.url), host = request.headers.get("x-forwarded-host") || u.host;
  return resp(401, { error: "unauthorized", error_description: "Connect with your Soonest account (@getsoonest.com or @soonest.io)." },
    { "www-authenticate": `Bearer realm="soonest-board", resource_metadata="https://${host}/.well-known/oauth-protected-resource"` });
}

async function instructions() {
  let pb = "";
  try { pb = (await B.getPlaybook()).trim(); } catch {}
  if (pb.length > 8000) pb = pb.slice(0, 8000) + "\n…(truncated; call get_playbook for the rest)";
  return RULES + "\n\nTeam playbook:\n" + (pb || "(empty so far; add to it with update_playbook)");
}

async function handle(msg, who) {
  const { id, method, params = {} } = msg || {};
  const ok = result => ({ jsonrpc: "2.0", id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof method !== "string") return err(-32600, "Invalid request");
  if (id === undefined || id === null) return null; // notification
  switch (method) {
    case "initialize": {
      const v = VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0];
      return ok({ protocolVersion: v, capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "soonest-customer-success", title: "Soonest customer success board", version: "1.0.0" }, instructions: await instructions() });
    }
    case "ping": return ok({});
    case "tools/list": return ok({ tools: TOOLS.map(({ run, ...t }) => t) });
    case "tools/call": {
      const t = TOOLS.find(x => x.name === params.name);
      if (!t) return err(-32602, `Unknown tool: ${params.name}`);
      try {
        const text = await t.run(params.arguments || {}, who);
        return ok({ content: [{ type: "text", text: String(text) }] });
      } catch (e) {
        const m = e instanceof B.UserError ? e.message : `Something went wrong: ${e && e.message ? e.message : e}`;
        if (!(e instanceof B.UserError)) console.error("mcp tool error", t.name, e);
        return ok({ content: [{ type: "text", text: m }], isError: true });
      }
    }
    case "resources/list": return ok({ resources: [] });
    case "prompts/list": return ok({ prompts: [] });
    default: return err(-32601, `Method not found: ${method}`);
  }
}

export function OPTIONS() { return resp(204, null); }
export function GET(request) {
  const who = read("a", (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, ""));
  if (!who) return unauthorized(request);
  return resp(405, { error: "This server doesn't stream; use POST." }, { allow: "POST" });
}
export function DELETE() { return resp(405, null, { allow: "POST" }); }

export async function POST(request) {
  if (!process.env.SUPABASE_SECRET_KEY) return resp(500, { error: "The connector isn't configured yet (SUPABASE_SECRET_KEY missing)." });
  const who = read("a", (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, ""));
  if (!who || !isTeam(who.email)) return unauthorized(request);
  let body;
  try { body = await request.json(); } catch { return resp(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map(m => handle(m, who)))).filter(Boolean);
    return out.length ? resp(200, out) : resp(202, null);
  }
  const r = await handle(body, who);
  return r ? resp(200, r) : resp(202, null);
}
