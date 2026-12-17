// Shared Fathom processing: matches a meeting to a customer, files it as a note, updates
// "last met", fills blank fields from the transcript, or sends it to the review list.
//
// Vercel environment variables (Settings -> Environment Variables):
//   SUPABASE_SECRET_KEY      Supabase secret key (sb_secret_...). Never commit it.
//   FATHOM_WEBHOOK_SECRETS   Every teammate's Fathom webhook secret (whsec_...),
//                            separated by commas. One per person who records calls.
//   ANTHROPIC_API_KEY        Optional. Turns on "suggested updates" pulled from the call.
import { createHmac, timingSafeEqual, createHash } from "node:crypto";

export const SUPABASE_URL = "https://ipiwmluscgvkbpzahias.supabase.co";
const OWN_DOMAINS = ["getsoonest.com", "soonest.io"];
// Personal email providers say nothing about which customer a call is with.
const FREE_MAIL = ["gmail.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com", "live.com", "icloud.com", "me.com", "aol.com", "msn.com", "proton.me", "protonmail.com"];
const TZ = "America/Denver";
const SUGGESTABLE = ["contact.name", "contact.role", "contact.email", "contact.phone", "payroll", "suite",
  "accounting", "otherTools", "needs", "instructions", "trained", "recurring", "checkinCadence",
  "nextCheckin", "goLive", "renewal", "contractStart", "terms"];

export const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// Any variable whose name starts with FATHOM_WEBHOOK_SECRET counts (e.g. FATHOM_WEBHOOK_SECRETS, FATHOM_WEBHOOK_SECRET_JASON).
export function webhookSecrets() {
  return Object.keys(process.env).filter(k => k.startsWith("FATHOM_WEBHOOK_SECRET"))
    .flatMap(k => String(process.env[k] || "").split(",")).map(s => s.trim()).filter(Boolean);
}

export function verify(headers, raw) {
  const id = headers.get("webhook-id"), ts = headers.get("webhook-timestamp"), sigHeader = headers.get("webhook-signature");
  if (!id || !ts || !sigHeader) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const secrets = webhookSecrets();
  const given = sigHeader.split(" ").map(s => s.split(",").pop()).filter(Boolean);
  for (const secret of secrets) {
    const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
    const expected = createHmac("sha256", key).update(`${id}.${ts}.${raw}`).digest("base64");
    for (const g of given) {
      const a = Buffer.from(g), b = Buffer.from(expected);
      if (a.length === b.length && timingSafeEqual(a, b)) return true;
    }
  }
  return false;
}

// The Supabase secret key from Vercel. Tolerates stray text pasted around it (labels, arrows, spaces).
export function secretKey() {
  const raw = String(process.env.SUPABASE_SECRET_KEY || "");
  const m = raw.match(/sb_secret_[A-Za-z0-9_-]+/) || raw.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
  return m ? m[0] : raw.trim();
}

export async function sb(path, init = {}) {
  const key = secretKey();
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: key, "content-type": "application/json", ...(init.headers || {}) }
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const t = await res.text();
  return t ? JSON.parse(t) : null;
}

const norm = s => String(s || "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
const localDate = iso => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
const stripLinks = md => String(md || "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").trim();

const list = v => String(v || "").toLowerCase().split(/[\s,;]+/).filter(Boolean);
const phrases = v => String(v || "").split(/[,;\n]+/).map(norm).filter(p => p.length >= 3);
const hasPhrase = (text, p) => ` ${text} `.includes(` ${p} `);

// Order: exact email -> email domain -> HubSpot company -> name or alias in the title -> contact name.
function matchCustomer(customers, meeting, domains, people) {
  const emails = people.map(p => p.email).filter(Boolean);
  for (const c of customers) {
    const known = [...list(c.data.emails), ...list(c.data.contact && c.data.contact.email)];
    if (emails.some(e => known.includes(e))) return c;
  }
  for (const c of customers) {
    const ds = list(c.data.domains);
    if (domains.some(d => ds.includes(d))) return c;
  }
  const crm = (meeting.crm_matches && meeting.crm_matches.companies) || [];
  for (const co of crm) {
    const n = norm(co.name);
    const c = customers.find(c => { const m = norm(c.data.name); return m && n && (m.includes(n) || n.includes(m)); });
    if (c) return c;
  }
  const title = norm(`${meeting.title || ""} ${meeting.meeting_title || ""}`);
  for (const c of customers) {
    const inParens = (String(c.data.name || "").match(/\(([^)]+)\)/g) || []).map(x => norm(x.slice(1, -1)));
    const names = [norm(c.data.name), ...inParens, ...phrases(c.data.aliases)].filter(p => p.length >= 3);
    if (names.some(p => hasPhrase(title, p))) return c;
  }
  const attendeeNames = people.map(p => norm(p.name)).filter(n => n.split(" ").length >= 2);
  for (const c of customers) {
    const cn = norm(c.data.contact && c.data.contact.name);
    if (cn.split(" ").length >= 2 && attendeeNames.includes(cn)) return c;
  }
  return null;
}

async function suggest(meeting, customer, summary, transcript) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key || !customer) return [];
  const known = {};
  for (const f of SUGGESTABLE) {
    const v = f.split(".").reduce((a, p) => (a == null ? a : a[p]), customer.data);
    if (v) known[f] = v;
  }
  const prompt = `You help a customer success team keep a customer record up to date from a meeting summary.
Customer: ${customer.data.name}
Fields already on file (JSON): ${JSON.stringify(known)}
Allowed fields: ${SUGGESTABLE.join(", ")}
Dates must be YYYY-MM-DD. suite must be one of Google, Microsoft, Both, Neither. recurring must be Yes or No. trained must be one of "Nobody yet", "Admins only", "Everyone". checkinCadence must be one of Weekly, "Every 2 weeks", Monthly, "Every 2 months", Quarterly.
Only suggest a field when the meeting clearly states it about this customer (for example they say which payroll system or EHR they use, who their point of contact is, or when they renew) and it is new or different from what's on file. Never guess, and ignore anything said about Soonest itself or other companies.
Reply with only a JSON array like [{"field":"payroll","value":"ADP"}], or [] if nothing qualifies.

Meeting: ${meeting.title || meeting.meeting_title} on ${meeting.recording_start_time}
Summary:
${summary.slice(0, 12000)}
${transcript ? `\nTranscript:\n${transcript.slice(0, 90000)}` : ""}`;
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 1200, messages: [{ role: "user", content: prompt }] })
    });
    if (!res.ok) return [];
    const out = await res.json();
    const text = (out.content || []).map(b => b.text || "").join("");
    const arr = JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1));
    return Array.isArray(arr) ? arr.filter(x => x && SUGGESTABLE.includes(x.field) && x.value != null && String(x.value).trim()).map(x => ({ field: x.field, value: String(x.value).slice(0, 500) })).slice(0, 12) : [];
  } catch { return []; }
}

// Free detail finder: looks for well-known product names in what the customer's own people say.
// [field, label stored on the board, pattern, case-sensitive?]
const KNOWN = [
  ["payroll", "ADP", /\bADP\b/], ["payroll", "Paychex", /\bpaychex\b/i], ["payroll", "Gusto", /\bgusto\b/i],
  ["payroll", "Paylocity", /\bpaylocity\b/i], ["payroll", "Paycom", /\bpaycom\b/i], ["payroll", "Paycor", /\bpaycor\b/i],
  ["payroll", "UKG", /\b(UKG|ultipro|kronos)\b/i], ["payroll", "Rippling", /\brippling\b/i], ["payroll", "Justworks", /\bjust ?works\b/i],
  ["payroll", "TriNet", /\btri ?net\b/i], ["payroll", "Insperity", /\binsperity\b/i], ["payroll", "Dayforce", /\b(dayforce|ceridian)\b/i],
  ["payroll", "isolved", /\bi ?solved\b/i], ["payroll", "QuickBooks Payroll", /\bquick ?books payroll\b/i], ["payroll", "Workday", /\bworkday\b/i],
  ["payroll", "Paycheck Plus", /\bpaycheck plus\b/i],
  ["accounting", "QuickBooks", /\bquick ?books\b(?! payroll)/i], ["accounting", "Xero", /\bxero\b/i], ["accounting", "Sage", /\bSage\b/],
  ["accounting", "NetSuite", /\bnet ?suite\b/i], ["accounting", "FreshBooks", /\bfresh ?books\b/i],
  ["ehr", "Epic", /\bEpic\b/], ["ehr", "athenahealth", /\bathena(health|one|net)?\b/i], ["ehr", "eClinicalWorks", /\b(eclinical ?works|eCW)\b/i],
  ["ehr", "NextGen", /\bnext ?gen\b/i], ["ehr", "ModMed", /\bmod ?med\b/i], ["ehr", "Oracle Health (Cerner)", /\bcerner\b/i],
  ["ehr", "Meditech", /\bmeditech\b/i], ["ehr", "Allscripts / Veradigm", /\b(allscripts|veradigm)\b/i], ["ehr", "Practice Fusion", /\bpractice fusion\b/i],
  ["ehr", "Tebra (Kareo)", /\b(tebra|kareo)\b/i], ["ehr", "AdvancedMD", /\badvanced ?md\b/i], ["ehr", "DrChrono", /\bdr ?chrono\b/i],
  ["ehr", "Greenway", /\bgreenway\b/i], ["ehr", "PCC", /\bPCC\b/], ["ehr", "Office Practicum", /\boffice practicum\b/i], ["ehr", "Elation", /\belation\b/i],
  ["google", "Google", /\b(gmail|google (workspace|calendar|drive|sheets|docs)|g ?suite)\b/i],
  ["microsoft", "Microsoft", /\b(outlook|office ?365|microsoft (365|teams|outlook)|ms teams|sharepoint|one ?drive)\b/i]
];

function scanKeywords(meeting, people, customer) {
  const lines = Array.isArray(meeting.transcript) ? meeting.transcript : [];
  const ours = new Set();
  for (const i of meeting.calendar_invitees || []) {
    const d = String(i.email_domain || (i.email || "").split("@")[1] || "").toLowerCase();
    if (OWN_DOMAINS.includes(d)) { ours.add(norm(i.name)); ours.add(norm(i.matched_speaker_display_name)); }
  }
  if (meeting.recorded_by) ours.add(norm(meeting.recorded_by.name));
  ours.delete("");
  // Only what the customer's side says counts, so "we integrate with ADP" from our team doesn't fill anything in.
  const theirs = lines.filter(t => {
    const em = String((t.speaker && t.speaker.matched_calendar_invitee_email) || "").toLowerCase();
    if (em) return !OWN_DOMAINS.includes(em.split("@")[1]);
    return !ours.has(norm(t.speaker && t.speaker.display_name));
  }).map(t => String(t.text || "")).join("\n");
  const out = [];
  if (theirs) {
    const best = field => {
      const counts = KNOWN.filter(k => k[0] === field).map(k => [k[1], (theirs.match(new RegExp(k[2].source, k[2].flags.includes("i") ? "gi" : "g")) || []).length]).filter(x => x[1] > 0);
      counts.sort((a, b) => b[1] - a[1]);
      return counts.length ? counts[0][0] : "";
    };
    const pay = best("payroll"); if (pay) out.push({ field: "payroll", value: pay });
    const acc = best("accounting"); if (acc) out.push({ field: "accounting", value: acc });
    const g = KNOWN.find(k => k[0] === "google")[2].test(theirs), m = KNOWN.find(k => k[0] === "microsoft")[2].test(theirs);
    if (g || m) out.push({ field: "suite", value: g && m ? "Both" : g ? "Google" : "Microsoft" });
    const ehr = best("ehr");
    if (ehr && !String(customer.data.otherTools || "").toLowerCase().includes(ehr.toLowerCase())) {
      out.push({ field: "otherTools", value: `EHR: ${ehr}`, append: true });
    }
  }
  // Fill in the main contact's email when they were on the invite.
  const c = customer.data.contact || {};
  if (c.name && !c.email) {
    const hit = people.find(p => norm(p.name) && norm(p.name) === norm(c.name));
    if (hit) out.push({ field: "contact.email", value: hit.email });
  }
  return out;
}

export async function processMeeting(meeting, opts = {}) {
  const invitees = Array.isArray(meeting.calendar_invitees) ? meeting.calendar_invitees : [];
  const external = [...new Set(invitees.map(i => String(i.email_domain || (i.email || "").split("@")[1] || "").toLowerCase())
    .filter(d => d && !OWN_DOMAINS.includes(d)))];
  const domains = external.filter(d => !FREE_MAIL.includes(d));
  const people = invitees.map(i => ({ name: String(i.name || i.matched_speaker_display_name || "").slice(0, 80), email: String(i.email || "").toLowerCase() }))
    .filter(p => p.email && !OWN_DOMAINS.includes(p.email.split("@")[1]));
  if (!external.length && !(meeting.crm_matches && (meeting.crm_matches.companies || []).length)) {
    return { skipped: "internal meeting" };
  }

  const when = meeting.recording_start_time || meeting.scheduled_start_time || meeting.created_at;
  const date = localDate(when);
  // Same call recorded by two teammates -> same id, so it's only filed once.
  const meetingKey = createHash("sha256").update(`${meeting.meeting_url || norm(meeting.meeting_title || meeting.title)}|${String(meeting.scheduled_start_time || when).slice(0, 16)}`).digest("hex").slice(0, 24);
  const noteId = `fathom-${meetingKey}`;

  const summary = stripLinks(meeting.default_summary && meeting.default_summary.markdown_formatted);
  // Read for details only; the full transcript is never saved on the board.
  const transcript = (Array.isArray(meeting.transcript) ? meeting.transcript : [])
    .map(t => `${(t.speaker && t.speaker.display_name) || "Speaker"}: ${t.text || ""}`).join("\n");
  const actions = (meeting.action_items || []).filter(a => a && a.description)
    .map(a => `- ${a.description}${a.assignee && a.assignee.name ? ` (${a.assignee.name})` : ""}`);
  const text = [`${meeting.title || meeting.meeting_title || "Fathom call"}`, summary, actions.length ? `Action items:\n${actions.join("\n")}` : ""]
    .filter(Boolean).join("\n\n").slice(0, 15000);
  const recorder = meeting.recorded_by && meeting.recorded_by.name ? meeting.recorded_by.name : "Fathom";
  const note = { kind: "Fathom summary", date, text, byLabel: `Fathom (${recorder})`, source: meeting.share_url || meeting.url || "", recordingId: meeting.recording_id, at: Date.now() };

  const customers = opts.customers || await sb("customers?select=id,data");
  const customer = matchCustomer(customers, meeting, domains, people);

  if (!customer) {
    await sb("meeting_inbox?on_conflict=id", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates" },
      body: JSON.stringify({ id: noteId, data: { title: meeting.title || meeting.meeting_title, date, domains, people: people.slice(0, 12),
      crm: ((meeting.crm_matches && meeting.crm_matches.companies) || []).map(c => c.name).filter(Boolean).slice(0, 3), byLabel: note.byLabel, noteId, note } })
    });
    return { filed: "inbox", id: noteId };
  }

  note.customerId = customer.id;
  const found = process.env.ANTHROPIC_API_KEY
    ? await suggest(meeting, customer, summary + (actions.length ? `\n\nAction items:\n${actions.join("\n")}` : ""), transcript)
    : scanKeywords(meeting, people, customer);
  // Blank fields are filled in automatically; anything that would change an existing value waits for someone to click Apply.
  const getF = (o, f) => f.split(".").reduce((a, p) => (a == null ? a : a[p]), o);
  const autoFill = found.filter(x => x.append || !getF(customer.data, x.field));
  note.suggestions = found.filter(x => !x.append && getF(customer.data, x.field) && String(getF(customer.data, x.field)).toLowerCase() !== String(x.value).toLowerCase())
    .map(({ field, value }) => ({ field, value }));
  if (autoFill.length) note.filledIn = autoFill.map(({ field, value }) => ({ field, value }));
  await sb("notes?on_conflict=id", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates" },
    body: JSON.stringify({ id: noteId, customer_id: customer.id, data: note })
  });

  const needsDate = !customer.data.lastCheckin || date > customer.data.lastCheckin;
  if (needsDate || autoFill.length) {
    const fresh = await sb(`customers?select=data&id=eq.${encodeURIComponent(customer.id)}`);
    const next = { ...((fresh && fresh[0] && fresh[0].data) || customer.data) };
    let changed = false;
    if (!next.lastCheckin || date > next.lastCheckin) { next.lastCheckin = date; changed = true; }
    for (const { field, value, append } of autoFill) {
      if (append) {
        const cur = String(next[field] || "");
        if (!cur.toLowerCase().includes(String(value).toLowerCase())) { next[field] = cur ? `${cur}, ${value}` : value; changed = true; }
        continue;
      }
      if (getF(next, field)) continue;
      if (field.startsWith("contact.")) { next.contact = { ...(next.contact || {}), [field.split(".")[1]]: value }; }
      else next[field] = value;
      changed = true;
    }
    if (changed) {
      next.updatedAt = Date.now();
      await sb(`customers?id=eq.${encodeURIComponent(customer.id)}`, { method: "PATCH", body: JSON.stringify({ data: next }) });
    }
  }
  return { filed: customer.id, id: noteId };
}
