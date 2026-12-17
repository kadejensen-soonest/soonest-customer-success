// One-time (or occasional) import of past Fathom meetings. Called from the board's
// "Import past Fathom calls" button by a signed-in Soonest teammate.
// Vercel environment variables: SUPABASE_SECRET_KEY, FATHOM_API_KEYS (comma-separated, one per person).
// Each request handles one page of one person's meetings and returns where to continue.
import { json, sb, processMeeting, SUPABASE_URL } from "../lib/core.js";

const PUBLISHABLE_KEY = "sb_publishable_HqLqwNbigQ-D29FtvawIwA_EL0yHSAi";
const DOMAINS = ["getsoonest.com", "soonest.io"];

async function signedInTeammate(request) {
  const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${token}` } });
  if (!res.ok) return null;
  const u = await res.json();
  const email = String(u.email || "").toLowerCase();
  return DOMAINS.includes(email.split("@")[1] || "") ? email : null;
}

export async function POST(request) {
  if (!(await signedInTeammate(request))) return json(401, { error: "Sign in with your Soonest account first." });
  const keys = (process.env.FATHOM_API_KEYS || "").split(",").map(s => s.trim()).filter(Boolean);
  if (!process.env.SUPABASE_SECRET_KEY || !keys.length) return json(500, { error: "Fathom import isn't set up yet: add FATHOM_API_KEYS in Vercel and redeploy." });

  let body = {};
  try { body = await request.json(); } catch {}
  const keyIndex = Math.max(0, Math.min(Number(body.keyIndex) || 0, keys.length - 1));
  const since = /^\d{4}-\d{2}-\d{2}$/.test(body.since || "") ? body.since : "2026-01-01";

  const params = new URLSearchParams({
    calendar_invitees_domains_type: "one_or_more_external",
    include_summary: "true", include_action_items: "true", include_transcript: "true", include_crm_matches: "true",
    created_after: `${since}T00:00:00Z`
  });
  if (body.cursor) params.set("cursor", String(body.cursor));
  const res = await fetch(`https://api.fathom.ai/external/v1/meetings?${params}`, { headers: { "X-Api-Key": keys[keyIndex] } });
  if (res.status === 429) return json(200, { retryAfter: Number(res.headers.get("retry-after")) || 10, next: { keyIndex, cursor: body.cursor || null } });
  if (!res.ok) return json(502, { error: `Fathom returned ${res.status} for key #${keyIndex + 1}. Check that the API key is correct.` });
  const page = await res.json();

  const customers = await sb("customers?select=id,data");
  const counts = { meetings: 0, filed: 0, inbox: 0, skipped: 0, failed: 0 };
  for (const meeting of page.items || []) {
    counts.meetings++;
    try {
      const r = await processMeeting(meeting, { customers });
      if (r.skipped) counts.skipped++; else if (r.filed === "inbox") counts.inbox++; else counts.filed++;
    } catch { counts.failed++; }
  }

  const next = page.next_cursor ? { keyIndex, cursor: page.next_cursor }
    : keyIndex + 1 < keys.length ? { keyIndex: keyIndex + 1, cursor: null } : null;
  return json(200, { ...counts, next });
}
