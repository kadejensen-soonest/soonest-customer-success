// Receives Fathom "new meeting content ready" webhooks and files each customer meeting on the board.
// Vercel environment variables: SUPABASE_SECRET_KEY, FATHOM_WEBHOOK_SECRETS (comma-separated whsec_ values).
import { verify, json, processMeeting } from "../lib/core.js";

export function GET() {
  return json(200, { ok: true, service: "Soonest customer success board: Fathom receiver" });
}

export async function POST(request) {
  const raw = await request.text();
  if (!process.env.SUPABASE_SECRET_KEY || !process.env.FATHOM_WEBHOOK_SECRETS) return json(500, { error: "Receiver isn't configured yet" });
  if (!verify(request.headers, raw)) return json(401, { error: "Invalid signature" });
  let meeting;
  try { meeting = JSON.parse(raw); } catch { return json(400, { error: "Bad JSON" }); }
  return json(200, await processMeeting(meeting));
}
