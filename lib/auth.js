// Sign-in for the Claude connector (OAuth 2.1 with PKCE and dynamic client registration).
// Teammates approve the connection on /oauth/authorize while signed in to the board with
// their Soonest Google account (@getsoonest.com or @soonest.io). Tokens are signed by this server, so nothing extra
// is stored. Signing key: MCP_TOKEN_SECRET if set, otherwise derived from SUPABASE_SECRET_KEY.
// To cut off someone's access, delete their user in Supabase (Authentication -> Users):
// their Claude stops working within an hour.
import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import { SUPABASE_URL, secretKey } from "./core.js";

export const DOMAINS = ["getsoonest.com", "soonest.io"];
export const PUBLISHABLE_KEY = "sb_publishable_HqLqwNbigQ-D29FtvawIwA_EL0yHSAi";
export const ACCESS_TTL = 3600;               // 1 hour
export const REFRESH_TTL = 30 * 24 * 3600;    // 30 days, renewed each time Claude refreshes
const CODE_TTL = 300;                         // 5 minutes

const b64 = buf => Buffer.from(buf).toString("base64url");
function key() {
  const base = process.env.MCP_TOKEN_SECRET || secretKey();
  if (!base) throw new Error("SUPABASE_SECRET_KEY isn't set");
  return createHmac("sha256", base).update("soonest-board-mcp-v1").digest();
}

export function sign(type, payload, ttl) {
  const body = b64(JSON.stringify({ ...payload, t: type, exp: ttl ? Math.floor(Date.now() / 1000) + ttl : undefined }));
  const mac = b64(createHmac("sha256", key()).update(type + "." + body).digest());
  return `sb${type}_${body}.${mac}`;
}

export function read(type, token) {
  const m = /^sb([a-z])_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(token || ""));
  if (!m || m[1] !== type) return null;
  const want = createHmac("sha256", key()).update(type + "." + m[2]).digest();
  const got = Buffer.from(m[3], "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let p;
  try { p = JSON.parse(Buffer.from(m[2], "base64url").toString()); } catch { return null; }
  if (p.t !== type || (p.exp && p.exp < Date.now() / 1000)) return null;
  return p;
}

// Where Claude may send people back to after they approve.
export function allowedRedirect(uri) {
  let u;
  try { u = new URL(uri); } catch { return false; }
  if (u.protocol === "https:" && ["claude.ai", "claude.com"].includes(u.hostname) && u.pathname === "/api/mcp/auth_callback") return true;
  // Claude Desktop and Claude Code listen on a local port during sign-in.
  if (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return true;
  return false;
}

export const pkceOk = (verifier, challenge) =>
  typeof verifier === "string" && verifier.length >= 43 && b64(createHash("sha256").update(verifier).digest()) === challenge;

export const isTeam = email => DOMAINS.includes(String(email || "").toLowerCase().split("@")[1] || "");

// A board session token from the browser -> the teammate it belongs to.
export async function userFromBoardSession(accessToken) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) return null;
  const u = await res.json();
  if (!isTeam(u.email)) return null;
  const md = u.user_metadata || {};
  return { sub: u.id, email: String(u.email).toLowerCase(), name: md.full_name || md.name || "" };
}

// Still a board user? (Checked on every token refresh.) true / false / null when Supabase can't be reached.
export async function stillActive(sub) {
  const k = secretKey();
  try {
    const url = `${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(sub)}`;
    let res = await fetch(url, { headers: { apikey: k } });
    if (res.status === 401 || res.status === 403) res = await fetch(url, { headers: { apikey: k, Authorization: `Bearer ${k}` } });
    if (res.status === 404) return false;
    if (!res.ok) return null;
    const u = await res.json();
    return isTeam(u.email) && !(u.banned_until && new Date(u.banned_until) > new Date());
  } catch { return null; }
}

export const issueCode = p => sign("c", p, CODE_TTL);
export function issueTokens(user) {
  const who = { sub: user.sub, email: user.email, name: user.name };
  return {
    access_token: sign("a", who, ACCESS_TTL),
    token_type: "Bearer",
    expires_in: ACCESS_TTL,
    refresh_token: sign("r", who, REFRESH_TTL),
    scope: "board"
  };
}
