// Board actions for the Claude connector. Mirrors what the board page does, using the server key,
// and labels every change with the teammate who made it.
import { sb, SUPABASE_URL } from "./core.js";

export const STAGES = ["Prospect", "Signed", "Building schedule", "Training", "First schedule live", "Live", "At risk", "Lost"];
export const OWNERS = ["Kade", "Hugo", "Jason"];
export const HEALTH = { green: "likely to renew", yellow: "watch", red: "renewal at risk" };
export const CADENCES = ["Weekly", "Every 2 weeks", "Monthly", "Every 2 months", "Quarterly"];
export const STEPS = ["Kickoff call held", "Onboarding sheet received", "Schedule templates received", "Schedule built in Soonest", "Payroll export set up", "Admins trained", "All staff trained", "Go-live", "30-day check-in"];
export const NOTE_KINDS = ["Note", "Meeting", "Call", "Email"];
const MEETING_KINDS = ["Meeting", "Call", "Fathom summary"];
const FREE_MAIL = /^(gmail|googlemail|yahoo|outlook|hotmail|live|icloud|me|aol|msn|proton|protonmail)\.(com|me)$/i;
const BUCKET = "customer-files", PLAYBOOK = "team/playbook.md";
const TZ = "America/Denver";

// field -> allowed values (null = free text, "date" = YYYY-MM-DD)
export const FIELDS = {
  name: null, stage: STAGES, owner: OWNERS, health: Object.keys(HEALTH), goLive: "date",
  domains: null, emails: null, aliases: null,
  "contact.name": null, "contact.role": null, "contact.email": null, "contact.phone": null,
  recurring: ["Yes", "No"], checkinCadence: CADENCES, lastCheckin: "date", nextCheckin: "date",
  trained: ["Nobody yet", "Admins only", "Everyone"], needs: null, instructions: null,
  contractStart: "date", renewal: "date", terms: null,
  payroll: null, suite: ["Google", "Microsoft", "Both", "Neither"], accounting: null, otherTools: null
};
const SCHED_FIELDS = { label: null, runBy: ["Soonest", "Group"], person: null, cadence: CADENCES, lastRun: "date", nextRun: "date" };

export const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const days = d => Math.round((Date.parse(d + "T00:00:00Z") - Date.parse(today() + "T00:00:00Z")) / 86400000);
const get = (o, k) => k.split(".").reduce((a, p) => a == null ? a : a[p], o) ?? "";
const setp = (o, k, v) => { const ps = k.split("."); let a = o; ps.slice(0, -1).forEach(p => { if (!a[p] || typeof a[p] !== "object") a[p] = {}; a = a[p]; }); a[ps[ps.length - 1]] = v; };
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const newId = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const scheds = c => Array.isArray(c.schedules) ? c.schedules : [];
export const label = who => `${who.name || who.email} (via Claude)`;

export class UserError extends Error {}
const fail = m => { throw new UserError(m); };

function checkValue(field, value, allowed) {
  if (value === null || value === "") return "";
  const v = String(value).trim();
  if (allowed === "date") { if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) fail(`${field} must be a date like 2026-12-31`); return v; }
  if (Array.isArray(allowed)) {
    const hit = allowed.find(a => a.toLowerCase() === v.toLowerCase());
    if (!hit) fail(`${field} must be one of: ${allowed.join(", ")}`);
    return hit;
  }
  return v;
}

// ---- data access ----
export async function allCustomers() {
  const rows = await sb("customers?select=id,data");
  return rows.map(r => ({ id: r.id, ...r.data }));
}
async function getRow(id) {
  const rows = await sb(`customers?select=id,data&id=eq.${encodeURIComponent(id)}`);
  if (!rows.length) fail(`No customer with id ${id}`);
  return rows[0].data;
}
async function saveRow(id, data) {
  await sb(`customers?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ data }) });
}
async function patch(id, changes) {
  const cur = await getRow(id);
  const next = { ...cur, ...changes, updatedAt: Date.now() };
  await saveRow(id, next);
  return next;
}

// Find a customer by id, name, alias or part of the name.
export async function resolve(ref) {
  const list = await allCustomers();
  const r = String(ref || "").trim(), n = norm(r);
  if (!r) fail("Say which customer (name or id).");
  let hit = list.find(c => c.id === r) || list.filter(c => norm(c.name) === n);
  if (!Array.isArray(hit)) return hit;
  if (hit.length === 1) return hit[0];
  if (!hit.length) hit = list.filter(c => String(c.aliases || "").split(/[,;]+/).map(norm).includes(n));
  if (hit.length === 1) return hit[0];
  if (!hit.length) hit = list.filter(c => n && norm(c.name).includes(n));
  if (hit.length === 1) return hit[0];
  if (!hit.length) fail(`No customer matches "${r}". Customers: ${list.map(c => c.name).filter(Boolean).sort().join(", ")}`);
  fail(`"${r}" matches more than one customer: ${hit.map(c => `${c.name} (id ${c.id})`).join(", ")}. Use the id.`);
}

function summary(c) {
  const cl = c.checklist || [];
  const parts = [`${c.name || "Untitled"} [id ${c.id}]`, `stage: ${c.stage || "Signed"}`, `owner: ${c.owner || "none"}`, `outlook: ${c.health || "green"}`];
  if (c.contact && c.contact.name) parts.push(`contact: ${c.contact.name}`);
  parts.push(c.lastCheckin ? `last met ${c.lastCheckin}` : "no meeting logged");
  if (c.nextCheckin) parts.push(`next meeting ${c.nextCheckin}`);
  if (c.goLive) parts.push(`go-live ${c.goLive}`);
  if (c.renewal) parts.push(`renews ${c.renewal}`);
  if (cl.length) parts.push(`checklist ${cl.filter(x => x.done).length}/${cl.length}`);
  return parts.join(" · ");
}

// ---- tools ----
export async function listCustomers({ search, stage, owner, include_prospects, include_lost } = {}) {
  let list = await allCustomers();
  if (stage) { const s = checkValue("stage", stage, STAGES); list = list.filter(c => (c.stage || "Signed") === s); }
  else list = list.filter(c => (include_prospects || c.stage !== "Prospect") && (include_lost || c.stage !== "Lost"));
  if (owner) list = list.filter(c => norm(c.owner) === norm(owner));
  if (search) {
    const q = String(search).toLowerCase();
    const notes = await sb("notes?select=customer_id,data->>text");
    const noteText = {};
    notes.forEach(n => { noteText[n.customer_id] = (noteText[n.customer_id] || "") + " " + (n.text || ""); });
    list = list.filter(c => [c.name, c.aliases, c.contact && c.contact.name, c.contact && c.contact.email, c.needs, c.instructions, c.terms, c.payroll, c.accounting, c.otherTools, noteText[c.id]].join(" ").toLowerCase().includes(q));
  }
  list.sort((a, b) => STAGES.indexOf(a.stage || "Signed") - STAGES.indexOf(b.stage || "Signed") || String(a.name).localeCompare(String(b.name)));
  if (!list.length) return "No customers match.";
  return `${list.length} customer${list.length > 1 ? "s" : ""}:\n` + list.map(summary).join("\n");
}

export async function getCustomer({ customer, notes_limit }) {
  const c = await resolve(customer);
  const limit = Math.max(0, Math.min(Number(notes_limit ?? 15) || 0, 100));
  const rows = await sb(`notes?select=id,data&customer_id=eq.${encodeURIComponent(c.id)}`);
  const notes = rows.map(r => ({ id: r.id, ...r.data })).sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.at || 0) - (a.at || 0));
  const { id, ...data } = c;
  const shown = notes.slice(0, limit).map(n => `--- ${n.date || "?"} · ${n.kind || "Note"} · ${n.byLabel || ""}${n.source ? " · " + n.source : ""}\n${n.text || ""}`);
  return `Customer id: ${id}\n${JSON.stringify(data, null, 2)}\n\nNotes (${notes.length} total, newest first${notes.length > limit ? `, showing ${limit}` : ""}):\n${shown.join("\n\n") || "none"}`;
}

export async function addNote({ customer, text, kind, date }, who) {
  const c = await resolve(customer);
  const t = String(text || "").trim();
  if (!t) fail("The note is empty.");
  const k = kind ? checkValue("kind", kind, NOTE_KINDS) : "Note";
  const d = date ? checkValue("date", date, "date") : today();
  const id = newId("n");
  const note = { customerId: c.id, text: t, kind: k, date: d, by: who.email, byLabel: label(who), at: Date.now() };
  await sb("notes", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ id, customer_id: c.id, data: note }) });
  let extra = "";
  if (MEETING_KINDS.includes(k) && d <= today() && (!c.lastCheckin || d > c.lastCheckin)) { await patch(c.id, { lastCheckin: d }); extra = ` "Last met" is now ${d}.`; }
  return `Added a ${k.toLowerCase()} to ${c.name} dated ${d}.${extra}`;
}

export async function updateCustomer({ customer, changes }) {
  const c = await resolve(customer);
  if (!changes || typeof changes !== "object" || !Object.keys(changes).length) fail("No changes given.");
  const cur = await getRow(c.id), next = structuredClone(cur), lines = [];
  for (const [f, v] of Object.entries(changes)) {
    if (!(f in FIELDS)) fail(`Unknown field "${f}". Fields: ${Object.keys(FIELDS).join(", ")}. Use the checklist, schedule and link tools for those.`);
    const val = checkValue(f, v, FIELDS[f]);
    const before = get(cur, f);
    if (String(before) === val) continue;
    setp(next, f, val);
    lines.push(`${f}: ${before === "" ? "(blank)" : JSON.stringify(before)} → ${val === "" ? "(blank)" : JSON.stringify(val)}`);
  }
  if (!lines.length) return `Nothing changed on ${c.name}; those values were already set.`;
  next.updatedAt = Date.now();
  await saveRow(c.id, next);
  return `Updated ${next.name || c.name}:\n` + lines.join("\n");
}

export async function addCustomer({ name, stage, owner, ...rest }) {
  const n = String(name || "").trim();
  if (!n) fail("Give the customer's name.");
  const list = await allCustomers();
  const dupe = list.find(c => norm(c.name) === norm(n));
  if (dupe) fail(`${dupe.name} is already on the board (id ${dupe.id}, stage ${dupe.stage}).`);
  const data = { name: n, stage: stage ? checkValue("stage", stage, STAGES) : "Signed", owner: owner ? checkValue("owner", owner, OWNERS) : "", health: "green",
    schedules: [{ label: "", runBy: "", person: "", cadence: "", lastRun: "", nextRun: "" }], checklist: STEPS.map(t => ({ t, done: false })), links: [],
    createdAt: Date.now(), updatedAt: Date.now() };
  for (const [f, v] of Object.entries(rest || {})) { if (f in FIELDS && v != null && v !== "") setp(data, f, checkValue(f, v, FIELDS[f])); }
  const id = (n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "customer") + "-" + Date.now().toString(36).slice(-4);
  await sb("customers", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ id, data }) });
  return `Added ${n} to the board in "${data.stage}" (id ${id}) with the standard onboarding checklist.`;
}

export async function setChecklist({ customer, step, done, add_if_missing }) {
  const c = await resolve(customer);
  const cl = structuredClone(c.checklist || []);
  const s = String(step ?? "").trim();
  if (!s) fail("Say which step.");
  let i = /^\d+$/.test(s) ? Number(s) - 1 : cl.findIndex(x => norm(x.t) === norm(s));
  if (i < 0 || i >= cl.length) i = cl.findIndex(x => norm(x.t).includes(norm(s)));
  if (i < 0) {
    if (!add_if_missing) fail(`${c.name} has no step "${s}". Steps: ${cl.map((x, j) => `${j + 1}. ${x.t}`).join("; ")}. Set add_if_missing to add it.`);
    cl.push({ t: s, done: done !== false }); i = cl.length - 1;
  } else cl[i].done = done !== false;
  await patch(c.id, { checklist: cl });
  return `${c.name}: "${cl[i].t}" is ${cl[i].done ? "done" : "not done"}. Checklist ${cl.filter(x => x.done).length}/${cl.length}.`;
}

export async function updateSchedule({ customer, schedule, changes, add_new }) {
  const c = await resolve(customer);
  const ss = structuredClone(scheds(c));
  let i;
  if (add_new) { ss.push({ label: "", runBy: "", person: "", cadence: "", lastRun: "", nextRun: "" }); i = ss.length - 1; }
  else if (schedule == null || schedule === "") { if (ss.length > 1) fail(`${c.name} has ${ss.length} schedules: ${ss.map((x, j) => `${j + 1}. ${x.label || "Schedule " + (j + 1)}`).join("; ")}. Say which.`); if (!ss.length) ss.push({}); i = 0; }
  else {
    const s = String(schedule);
    i = /^\d+$/.test(s) ? Number(s) - 1 : ss.findIndex(x => norm(x.label).includes(norm(s)));
    if (i < 0 || i >= ss.length) fail(`No schedule "${s}" on ${c.name}. Schedules: ${ss.map((x, j) => `${j + 1}. ${x.label || "Schedule " + (j + 1)}`).join("; ") || "none"}.`);
  }
  const lines = [];
  for (const [f, v] of Object.entries(changes || {})) {
    if (!(f in SCHED_FIELDS)) fail(`Unknown schedule field "${f}". Fields: ${Object.keys(SCHED_FIELDS).join(", ")}`);
    const val = checkValue(f, v, SCHED_FIELDS[f]);
    lines.push(`${f}: ${JSON.stringify(ss[i][f] || "")} → ${JSON.stringify(val)}`);
    ss[i][f] = val;
  }
  await patch(c.id, { schedules: ss });
  return `${c.name}, ${ss[i].label || "schedule " + (i + 1)}${add_new ? " (new)" : ""}:\n${lines.join("\n") || "no field changes"}`;
}

export async function addLink({ customer, label: lbl, url }) {
  const c = await resolve(customer);
  if (!/^https:\/\//i.test(String(url || ""))) fail("Links must start with https://");
  const links = structuredClone(c.links || []);
  if (links.some(l => l.url === url)) return `${c.name} already has that link.`;
  links.push({ label: String(lbl || "").trim() || url, url });
  await patch(c.id, { links });
  return `Added the link "${lbl || url}" to ${c.name}.`;
}

export async function whatsDue({ days: win } = {}) {
  const w = Math.max(1, Math.min(Number(win) || 14, 120));
  const out = [];
  for (const c of await allCustomers()) {
    if (c.stage === "Lost" || c.stage === "Prospect") continue;
    const name = c.name || "Untitled";
    const push = (date, what, lim) => { if (date && days(date) <= lim) out.push({ name, date, what }); };
    scheds(c).forEach(s => { const l = s.label ? ` (${s.label})` : ""; push(s.nextRun, s.runBy === "Group" ? `Confirm ${s.person || "they"} ran the schedule${l}` : `Run the schedule${l}`, w); });
    push(c.nextCheckin, "Meeting", w); push(c.renewal, "Renewal", Math.max(w, 60));
    if (!["Live", "First schedule live"].includes(c.stage)) push(c.goLive, "Go-live", Math.max(w, 21));
    if (c.recurring !== "Yes" && c.lastCheckin && -days(c.lastCheckin) > 30 && !(c.nextCheckin && days(c.nextCheckin) >= 0)) out.push({ name, date: c.lastCheckin, what: "No meeting since", stale: true });
  }
  if (!out.length) return `Nothing due in the next ${w} days.`;
  out.sort((a, b) => (a.stale ? -1 : 0) - (b.stale ? -1 : 0) || a.date.localeCompare(b.date));
  return `Today is ${today()}.\n` + out.map(x => { const d = days(x.date); return `${x.name}: ${x.what} · ${x.date}${x.stale ? "" : d < 0 ? ` (${-d} days overdue)` : d === 0 ? " (today)" : ""}`; }).join("\n");
}

export async function listCalls() {
  const rows = await sb("meeting_inbox?select=id,data");
  if (!rows.length) return "No Fathom calls are waiting for review.";
  return rows.map(r => ({ id: r.id, ...r.data })).sort((a, b) => String(b.date).localeCompare(String(a.date))).map(m => {
    const who = (m.people || []).map(p => p.name ? `${p.name} <${p.email}>` : p.email).join(", ") || (m.domains || []).join(", ") || "no outside attendees listed";
    return `[call id ${m.id}] ${m.date || "?"} · ${m.title || "Untitled call"} · ${m.byLabel || ""}\nWith: ${who}${m.crm && m.crm.length ? `\nHubSpot company: ${m.crm.join(", ")}` : ""}${m.note && m.note.source ? `\nRecording: ${m.note.source}` : ""}${m.note && m.note.text ? `\nSummary: ${String(m.note.text).slice(0, 600)}` : ""}`;
  }).join("\n\n");
}

async function inboxItem(id) {
  const rows = await sb(`meeting_inbox?select=id,data&id=eq.${encodeURIComponent(id)}`);
  if (!rows.length) fail(`No call with id ${id} is waiting for review (it may already be filed).`);
  return { id: rows[0].id, ...rows[0].data };
}

export async function fileCall({ call_id, customer }) {
  const m = await inboxItem(call_id);
  const c = await resolve(customer);
  const note = { ...m.note, customerId: c.id };
  await sb("notes?on_conflict=id", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify({ id: m.noteId || newId("fathom-"), customer_id: c.id, data: note }) });
  const cur = await getRow(c.id), ch = {};
  if (note.date && (!cur.lastCheckin || note.date > cur.lastCheckin)) ch.lastCheckin = note.date;
  const split = v => String(v || "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  const hd = split(cur.domains), he = split(cur.emails);
  const addD = (m.domains || []).filter(d => !hd.includes(d) && !FREE_MAIL.test(d));
  const addE = (m.people || []).map(p => String(p.email || "").toLowerCase()).filter(e => e && FREE_MAIL.test(e.split("@")[1] || "") && !he.includes(e));
  if (addD.length) ch.domains = [...hd, ...addD].join(", ");
  if (addE.length) ch.emails = [...he, ...addE].join(", ");
  await patch(c.id, ch);
  await sb(`meeting_inbox?id=eq.${encodeURIComponent(m.id)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  const learned = [...addD, ...addE];
  return `Filed "${m.title || "the call"}" (${m.date}) under ${c.name}.${learned.length ? ` Future calls from ${learned.join(", ")} will match automatically.` : ""}`;
}

export async function dismissCall({ call_id }) {
  const m = await inboxItem(call_id);
  await sb(`meeting_inbox?id=eq.${encodeURIComponent(m.id)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  return `Removed "${m.title || "the call"}" (${m.date}) from the review list.`;
}

// ---- team playbook (a markdown file in the board's private storage) ----
async function storage(path, init = {}) {
  const k = process.env.SUPABASE_SECRET_KEY;
  const url = `${SUPABASE_URL}/storage/v1/object/${path}`;
  let res = await fetch(url, { ...init, headers: { apikey: k, ...(init.headers || {}) } });
  if (res.status === 401 || res.status === 403) res = await fetch(url, { ...init, headers: { apikey: k, Authorization: `Bearer ${k}`, ...(init.headers || {}) } });
  return res;
}
export async function getPlaybook() {
  const res = await storage(`${BUCKET}/${PLAYBOOK}`);
  if (res.status === 400 || res.status === 404) return "";
  if (!res.ok) throw new Error(`Couldn't read the playbook (${res.status})`);
  return await res.text();
}
export async function savePlaybook({ text, mode }, who) {
  const add = String(text || "").trim();
  if (!add) fail("Nothing to save.");
  const cur = mode === "replace" ? "" : await getPlaybook();
  const next = mode === "replace" ? add : (cur.trim() ? cur.trimEnd() + "\n\n" : "") + add;
  const res = await storage(`${BUCKET}/${PLAYBOOK}`, { method: "POST", headers: { "content-type": "text/markdown; charset=utf-8", "x-upsert": "true", "cache-control": "max-age=0" }, body: next });
  if (!res.ok) throw new Error(`Couldn't save the playbook (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return mode === "replace" ? `Replaced the team playbook (${next.length} characters).` : `Added to the team playbook (now ${next.length} characters).`;
}
